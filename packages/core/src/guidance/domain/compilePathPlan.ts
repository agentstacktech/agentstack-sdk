import type {
  PathPlanResult,
  PathStepKind,
  PathStepPlan,
  Playbook,
  PlaybookNode,
  PlaybookStateV2,
} from '../types/playbookTypes';
import { deriveStepStatuses } from './deriveStepStatuses';
import { applyAggregateToPlan } from './pathProgressAggregate';
import {
  isPostExecuteQuestion,
  postExecuteQuestionsAfter,
  resolveNextFromQuestion,
} from './postExecuteQuestions';
import { resolveExecutionSteps, resolveExecutionStepsLegacy } from './resolveExecutionSteps';

export type CompassCompileContext = {
  hideOptionIds?: Set<string>;
};

function walkAnsweredQuestions(playbook: Playbook, state: PlaybookStateV2): string[] {
  const ids: string[] = [];
  let nodeId: string | null = playbook.entryNodeId;
  const guard = 32;

  for (let i = 0; i < guard && nodeId; i += 1) {
    const node = playbook.nodes[nodeId];
    if (!node || node.kind !== 'question') break;
    if (isPostExecuteQuestion(node)) break;
    ids.push(nodeId);
    if (!state.completedNodeIds.includes(nodeId)) break;
    const next = resolveNextFromQuestion(node, state.answers);
    if (!next) break;
    nodeId = next;
  }

  return ids;
}

function nodeTitle(node: PlaybookNode): string {
  if (node.kind === 'question') return node.promptDefault;
  if (node.kind === 'outcome') return node.messageDefault;
  return node.titleDefault ?? node.id;
}

function nodeToPlan(
  node: PlaybookNode,
  phase: PathStepPlan['phase'],
): Omit<PathStepPlan, 'status'> {
  const kind: PathStepKind =
    node.kind === 'verify' ? 'verify' : (node.kind as PathStepKind);

  const base: Omit<PathStepPlan, 'status'> = {
    nodeId: node.id,
    kind,
    phase,
    title: nodeTitle(node),
    help: 'help' in node && node.help ? node.help : [],
    estimatedMin: 'estimatedMin' in node ? node.estimatedMin : undefined,
  };

  if (node.kind === 'task') {
    return {
      ...base,
      titleKey: node.titleKey,
      mscTaskId: node.mscTaskId,
      resourceActionId: node.resourceActionId,
      verifySpec: node.verify,
    };
  }
  if (node.kind === 'capability') {
    return {
      ...base,
      kind: 'capability',
      titleKey: node.titleKey,
      taskId: node.taskId,
      fabricCapabilityId: node.fabricCapabilityId,
      fabricCapabilityDomain: node.fabricCapabilityDomain,
      capabilitySurface: node.surface ?? 'inline',
      verifySpec: node.verify,
    };
  }
  if (node.kind === 'verify') {
    return { ...base, verifySpec: node.verify };
  }
  if (node.kind === 'action') {
    return { ...base, portId: node.portId };
  }
  if (node.kind === 'recipe') {
    return { ...base, recipeId: node.recipeId, narrativeId: node.narrativeId };
  }
  if (node.kind === 'outcome') {
    return { ...base, messageKey: node.messageKey };
  }
  if (node.kind === 'question') {
    return { ...base, titleKey: node.promptKey };
  }
  return base;
}

export function compilePathPlan(
  playbook: Playbook,
  state: PlaybookStateV2,
  ctx: CompassCompileContext = {},
  focusedStepId: string | null = null,
): PathPlanResult {
  const questionIds = walkAnsweredQuestions(playbook, state);
  const currentQ = playbook.nodes[state.currentNodeId];
  if (
    currentQ?.kind === 'question' &&
    !isPostExecuteQuestion(currentQ) &&
    !questionIds.includes(state.currentNodeId)
  ) {
    questionIds.push(state.currentNodeId);
  }

  const discoverSteps: Omit<PathStepPlan, 'status'>[] = questionIds
    .map((id) => playbook.nodes[id])
    .filter((n): n is PlaybookNode => !!n && n.kind === 'question')
    .map((n) => nodeToPlan(n, 'discover'));

  const execIds =
    playbook.executionRules?.length
      ? resolveExecutionSteps(playbook, state)
      : resolveExecutionStepsLegacy(playbook, state);
  const execSteps: Omit<PathStepPlan, 'status'>[] = [];
  const plannedIds = new Set<string>();

  const appendExec = (node: PlaybookNode, phase: PathStepPlan['phase']) => {
    if (plannedIds.has(node.id)) return;
    plannedIds.add(node.id);
    execSteps.push(nodeToPlan(node, phase));
  };

  for (const id of execIds) {
    const node = playbook.nodes[id];
    if (!node) continue;
    if (
      node.kind === 'task' ||
      node.kind === 'capability' ||
      node.kind === 'verify' ||
      node.kind === 'action'
    ) {
      appendExec(node, node.kind === 'verify' ? 'verify' : 'execute');
    } else if (node.kind === 'recipe') {
      appendExec(node, 'execute');
    }

    for (const q of postExecuteQuestionsAfter(playbook, id)) {
      appendExec(q, 'discover');
    }
  }

  const outcomeNode = Object.values(playbook.nodes).find((n) => n.kind === 'outcome');
  const outcomeSteps = outcomeNode ? [nodeToPlan(outcomeNode, 'outcome')] : [];

  const raw = [...discoverSteps, ...execSteps, ...outcomeSteps];
  const explicitFocus = focusedStepId;
  const focus =
    focusedStepId ??
    (state.currentNodeId && raw.some((s) => s.nodeId === state.currentNodeId)
      ? state.currentNodeId
      : null);

  const withStatus = deriveStepStatuses(raw, state, focus);
  const aggregated = applyAggregateToPlan(withStatus);
  if (explicitFocus) {
    return { ...aggregated, focusedStepId: explicitFocus };
  }
  return aggregated;
}
