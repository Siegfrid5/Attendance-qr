// Services enforce the pure decision; transport code can translate this typed error.
import type { PolicyConfig, PolicyInput, PolicyDecision } from './policy-engine.ts';
import { evaluatePolicy } from './policy-engine.ts';
import { AuthorizationError } from '../errors/index.ts';
export function authorize(input: PolicyInput, config: PolicyConfig): PolicyDecision;
export function authorize(input: unknown, config: PolicyConfig): PolicyDecision;
export function authorize(input: unknown, config: PolicyConfig): PolicyDecision {
  const result = evaluatePolicy(input, config);
  if (!result.allowed) throw new AuthorizationError(result.reason);
  return result;
}
