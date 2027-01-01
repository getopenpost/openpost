// Package workflowcode evaluates pure JavaScript inside a fresh WebAssembly guest.
package workflowcode

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openpost/backend/internal/bytebudget"
	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/imports/wasi_snapshot_preview1"
)

//go:embed qjs.wasm
var engine []byte

var cache = wazero.NewCompilationCache()

var guests = make(chan struct{}, 4)

const maxBytes int64 = 288 * 1024
const maxRawOutputBytes int64 = maxBytes * 6
const maxErrorRunes = 500
const maxCodeBytes = 20000
const memoryPages = 1024 // 64 MiB, including the engine, stack and JS heap.
const setupTimeout = 30 * time.Second
const executionTimeout = 2 * time.Second

const (
	jsWrapperPrefix = "delete globalThis.std; delete globalThis.os; JSON.stringify((function(){const result = (function(input){\"use strict\";\n"
	jsWrapperMiddle = "\n})(JSON.parse("
	jsWrapperSuffix = ")); if (result && typeof result.then === \"function\") throw new Error(\"Return a JSON value synchronously; asynchronous code is not supported\"); return result;})())"
)

type sizeError struct {
	message string
	cause   error
}

func (e *sizeError) Error() string { return e.message }
func (e *sizeError) Unwrap() error { return e.cause }

func runtimeConfig() wazero.RuntimeConfig {
	return wazero.NewRuntimeConfig().WithCompilationCache(cache).WithMemoryLimitPages(memoryPages).WithCloseOnContextDone(true)
}

func Evaluate(ctx context.Context, code string, input any) (any, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	value, err := evaluate(ctx, code, input)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return value, err
}

func evaluate(ctx context.Context, code string, input any) (any, error) {
	if len(code) > maxCodeBytes {
		return nil, &sizeError{message: "JavaScript input is too large", cause: bytebudget.ErrExceeded}
	}
	data, err := bytebudget.MarshalJSON(bytebudget.New(maxBytes), input)
	if err != nil {
		if errors.Is(err, bytebudget.ErrExceeded) {
			return nil, wrapSizeError("JavaScript input is too large", err)
		}
		return nil, errors.New("JavaScript input is too large")
	}

	select {
	case guests <- struct{}{}:
		defer func() { <-guests }()
	default:
		return nil, errors.New("JavaScript engine is busy; try again later")
	}

	// Engine startup can be slow under build load; user code gets its own shorter budget.
	ctx, cancel := context.WithTimeout(ctx, setupTimeout)
	defer cancel()
	runtime := wazero.NewRuntimeWithConfig(ctx, runtimeConfig())
	defer runtime.Close(context.Background())
	if _, err := wasi_snapshot_preview1.Instantiate(ctx, runtime); err != nil {
		return nil, err
	}
	// The ABI imports this callback, but OpenPost exposes no Go objects or functions.
	if _, err := runtime.NewHostModuleBuilder("env").NewFunctionBuilder().WithFunc(func(uint32, uint64, uint32, uint32) uint64 { return 0 }).Export("jsFunctionProxy").Instantiate(ctx); err != nil {
		return nil, err
	}
	// No filesystem, environment, stdin, network, or host output is attached.
	compiled, err := runtime.CompileModule(ctx, engine)
	if err != nil {
		return nil, errors.New("JavaScript engine could not compile")
	}
	module, err := runtime.InstantiateModule(ctx, compiled, wazero.NewModuleConfig().WithStartFunctions().WithSysWalltime().WithSysNanotime())
	if err != nil {
		return nil, fmt.Errorf("JavaScript engine could not start: %w", err)
	}
	// Parse input as JSON so keys such as "__proto__" stay ordinary data.
	quoted, err := bytebudget.MarshalJSON(bytebudget.New(int64(len(data))*6+2), string(data))
	if err != nil {
		return nil, &sizeError{message: "JavaScript input is too large", cause: err}
	}
	sourceLimit := int64(len(jsWrapperPrefix) + len(jsWrapperMiddle) + len(jsWrapperSuffix) + len(code) + len(quoted))
	source, err := bytebudget.Concat(bytebudget.New(sourceLimit), jsWrapperPrefix, code, jsWrapperMiddle, string(quoted), jsWrapperSuffix)
	if err != nil {
		return nil, &sizeError{message: "JavaScript input is too large", cause: err}
	}
	return (guest{ctx: ctx, module: module}).evaluate(source)
}

func (g guest) evaluate(source string) (any, error) {
	rt, err := g.call("New_QJS", 32*1024*1024, 256*1024, 0, 0)
	if err != nil {
		return nil, err
	}
	jsctx, err := g.call("QJS_GetContext", rt)
	if err != nil {
		return nil, err
	}
	codePtr, err := g.write(source)
	if err != nil {
		return nil, err
	}
	filePtr, err := g.write("workflow.js")
	if err != nil {
		return nil, err
	}
	options, err := g.call("QJS_CreateEvalOption", codePtr, 0, 0, filePtr, 8)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(g.ctx, executionTimeout)
	defer cancel()
	g.ctx = ctx
	value, err := g.call("QJS_Eval", jsctx, options)
	if err != nil {
		return nil, err
	}
	return g.readResult(jsctx, value)
}

func (g guest) readResult(jsctx, value uint64) (any, error) {
	exception, err := g.call("JS_HasException", jsctx)
	if err != nil {
		return nil, err
	}
	if exception != 0 {
		value, err = g.call("JS_GetException", jsctx)
		if err != nil {
			return nil, err
		}
	}
	packed, err := g.call("QJS_ToCString", jsctx, value)
	if err != nil {
		return nil, err
	}
	location, ok := g.module.Memory().ReadUint64Le(uint32(packed))
	if !ok {
		return nil, errors.New("JavaScript returned no result")
	}
	length := uint32(location)
	if exception != 0 {
		raw, ok := g.module.Memory().Read(uint32(location>>32), min(length, maxErrorRunes*utf8.UTFMax))
		if !ok {
			return nil, errors.New("JavaScript returned an invalid result")
		}
		msg, _ := bytebudget.TruncateRunes(bytebudget.New(maxErrorRunes*utf8.UTFMax), string(raw), maxErrorRunes)
		return nil, fmt.Errorf("JavaScript: %s", msg)
	}
	if int64(length) > maxRawOutputBytes {
		return nil, &sizeError{message: "JavaScript output exceeds 288 KiB", cause: bytebudget.ErrExceeded}
	}
	bytes, ok := g.module.Memory().Read(uint32(location>>32), length)
	if !ok {
		return nil, errors.New("JavaScript returned an invalid result")
	}
	var result any
	if err := json.Unmarshal(bytes, &result); err != nil {
		if strings.Contains(err.Error(), "exceeded max depth") {
			return nil, &sizeError{message: "data exceeds the 10000-level nesting limit", cause: &bytebudget.ExceededError{DepthExceeded: true}}
		}
		return nil, errors.New("return a JSON value from JavaScript")
	}
	if err := bytebudget.ReserveValue(bytebudget.New(maxBytes), result); err != nil {
		return nil, wrapSizeError("JavaScript output exceeds 288 KiB", err)
	}
	return result, nil
}

func wrapSizeError(message string, err error) error {
	var exceeded *bytebudget.ExceededError
	if errors.As(err, &exceeded) && exceeded.DepthExceeded {
		return &sizeError{message: "data exceeds the 10000-level nesting limit", cause: err}
	}
	return &sizeError{message: message, cause: err}
}

type guest struct {
	ctx    context.Context
	module api.Module
}

func (g guest) call(name string, args ...uint64) (uint64, error) {
	function := g.module.ExportedFunction(name)
	if function == nil {
		return 0, errors.New("JavaScript engine contract is invalid")
	}
	values, err := function.Call(g.ctx, args...)
	if err != nil {
		return 0, errors.New("JavaScript stopped after exceeding its time or memory limit")
	}
	if len(values) == 0 {
		return 0, nil
	}
	return values[0], nil
}

func (g guest) write(value string) (uint64, error) {
	ptr, err := g.call("malloc", uint64(len(value)+1))
	if err != nil {
		return 0, err
	}
	if ptr == 0 || !g.module.Memory().Write(uint32(ptr), append([]byte(value), 0)) {
		return 0, errors.New("JavaScript memory limit exceeded")
	}
	return ptr, nil
}
