import type { ESTree } from "@oxlint/plugins";

export type ParameterOwner =
  | ESTree.ArrowFunctionExpression
  | ESTree.Function
  | ESTree.TSCallSignatureDeclaration
  | ESTree.TSConstructSignatureDeclaration
  | ESTree.TSConstructorType
  | ESTree.TSFunctionType
  | ESTree.TSMethodSignature;

export function parameterType(parameter: ESTree.ParamPattern): ESTree.TSType | undefined {
  if (parameter.type === "TSParameterProperty") return parameterType(parameter.parameter);
  if (parameter.typeAnnotation) return parameter.typeAnnotation.typeAnnotation;
  if (parameter.type === "RestElement") return parameterType(parameter.argument);
  if (parameter.type === "AssignmentPattern") return parameter.left.typeAnnotation?.typeAnnotation;
  return undefined;
}

export function parameterVisitors(checkParameters: (node: ParameterOwner) => void) {
  return {
    ArrowFunctionExpression: checkParameters,
    FunctionDeclaration: checkParameters,
    FunctionExpression: checkParameters,
    TSCallSignatureDeclaration: checkParameters,
    TSConstructSignatureDeclaration: checkParameters,
    TSConstructorType: checkParameters,
    TSDeclareFunction: checkParameters,
    TSEmptyBodyFunctionExpression: checkParameters,
    TSFunctionType: checkParameters,
    TSMethodSignature: checkParameters,
  };
}
