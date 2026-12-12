// Package output renders command results as either a friendly table
// or machine-readable JSON, depending on the global --json flag.
package output

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"text/tabwriter"
)

type Printer struct {
	JSON  bool
	Quiet bool
	Out   io.Writer
}

func (p *Printer) PrintJSON(v any) error {
	enc := json.NewEncoder(p.Out)
	enc.SetIndent("", "  ")
	return enc.Encode(v)
}

func (p *Printer) Printf(format string, args ...any) {
	if p.Quiet {
		return
	}
	_, _ = fmt.Fprintf(p.Out, format+"\n", args...)
}

func (p *Printer) Resultf(result any, format string, args ...any) error {
	if p.JSON {
		return p.PrintJSON(result)
	}
	p.Printf(format, args...)
	return nil
}

func (p *Printer) ResultTable(result any, header []string, rows [][]string) error {
	if p.JSON {
		return p.PrintJSON(result)
	}
	p.Table(header, rows)
	return nil
}

func (p *Printer) Table(header []string, rows [][]string) {
	if p.Quiet {
		return
	}
	tw := tabwriter.NewWriter(p.Out, 0, 0, 2, ' ', 0)
	if len(header) > 0 {
		_, _ = fmt.Fprintln(tw, strings.Join(header, "\t"))
	}
	for _, r := range rows {
		_, _ = fmt.Fprintln(tw, strings.Join(r, "\t"))
	}
	_ = tw.Flush()
}
