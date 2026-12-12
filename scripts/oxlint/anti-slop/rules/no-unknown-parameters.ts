import { defineRule, type ESTree } from "@oxlint/plugins";

import { parameterType, parameterVisitors, type ParameterOwner } from "../shared/parameters.ts";

const UNKNOWN_BOUNDARY_FUNCTION_PREFIXES = ["parse", "safe", "is", "has", "fromUnknown"];

function ownerName(node: ParameterOwner): string {
  if (node.type === "FunctionDeclaration") return node.id?.name ?? "";
  if (node.type !== "ArrowFunctionExpression" && node.type !== "FunctionExpression") return "";
  const { parent } = node;
  if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier")
    return parent.id.name;
  if (parent.type === "Property" && parent.key.type === "Identifier") return parent.key.name;
  return "";
}

function allowsUnknownParameters(node: ParameterOwner): boolean {
  const name = ownerName(node);
  return UNKNOWN_BOUNDARY_FUNCTION_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function parameterName(parameter: ESTree.ParamPattern, sourceText: string): string {
  if (parameter.type === "TSParameterProperty") {
    return parameterName(parameter.parameter, sourceText);
  }
  if (parameter.type === "AssignmentPattern") {
    return parameterName(parameter.left, sourceText);
  }
  if (parameter.type === "RestElement") {
    return parameterName(parameter.argument, sourceText);
  }
  return parameter.type === "Identifier"
    ? parameter.name
    : sourceText.replace(/\s*:\s*unknown\s*$/u, "");
}

/** Disallow unknown inputs except explicitly named error-cause enrichment. */
export const noUnknownParametersRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow explicitly unknown function parameters except `cause`; decode unknown input at its I/O boundary instead.",
    },
    messages: {
      unknownParameter:
        "Parameter `{{parameter}}` leaves input unparsed. Accept a named domain type; run the expected schema or parser at the I/O boundary before calling this function.",
    },
  },
  createOnce(context) {
    return parameterVisitors((node) => {
      if (allowsUnknownParameters(node)) return;
      for (const parameter of node.params) {
        const type = parameterType(parameter);
        if (type?.type !== "TSUnknownKeyword") continue;
        const name = parameterName(parameter, context.sourceCode.getText(parameter));
        if (name === "cause") continue;
        context.report({
          node: type,
          messageId: "unknownParameter",
          data: { parameter: name },
        });
      }
    });
  },
});
