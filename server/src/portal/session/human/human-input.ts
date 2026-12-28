import { HumanControlKind, SecretAnswer, type HumanControlData } from '@reticlehq/core';
import type { InboxAnswer } from './live-control.js';
import { answerOwnAsk } from './ask-owners.js';

/** What a person's control puts in the agent's inbox: guidance text, plus the structure behind it. */
export interface InboxEntry {
  text: string;
  answer?: InboxAnswer;
  changes?: string[];
}

const TEXT = {
  ANSWERED: (askId: string, value: string) => `The person answered ${askId}: ${value}`,
  SKIPPED: (askId: string) => `The person skipped ${askId}. Go on without an answer.`,
  FILLED: (askId: string) =>
    `The person answered ${askId} privately and Reticle filled the field. You never see the value.`,
  TYPED: (askId: string) => `The person typed the answer to ${askId} into the app themselves.`,
  TAKEOVER:
    'The person took over the app. Your actions wait until they hand back; do not drive through them. If another automation tool shares this tab, call reticle_session{action:"tune",sharedDriver:true}.',
  HANDBACK: 'The person gave the controls back.',
  HANDBACK_CHANGES: (changes: string[]) =>
    ` They changed: ${changes.join('; ')}. Go on from this state.`,
} as const;

function answerText(value: string | string[] | undefined): string {
  if (value === undefined) {
    return '';
  }
  return Array.isArray(value) ? value.join(', ') : value;
}

/**
 * The inbox entry for one human control, or undefined for a control that only moves state.
 *
 * One function so every way a person speaks to the agent (typed, answered, spoken, taken over,
 * handed back) reaches it on the same delivered-once path, with the structure kept beside the text:
 * an old agent reads `guidance`; a new one matches `answers` by `askId`.
 */
export function inboxEntryFor(data: HumanControlData): InboxEntry | undefined {
  switch (data.kind) {
    case HumanControlKind.MESSAGE:
    case HumanControlKind.VOICE_MESSAGE:
      return data.text === undefined ? undefined : { text: data.text };
    case HumanControlKind.ANSWER: {
      if (data.askId === undefined) {
        return undefined;
      }
      // An ask Reticle made itself (may an agent open this app?) is never the agent's to read.
      if (answerOwnAsk(data)) {
        return undefined;
      }
      if (data.value === undefined && SecretAnswer.FILLED === data.text) {
        return { text: TEXT.FILLED(data.askId), answer: { askId: data.askId } };
      }
      if (data.value === undefined && SecretAnswer.TYPED === data.text) {
        return { text: TEXT.TYPED(data.askId), answer: { askId: data.askId } };
      }
      if (true === data.skipped) {
        return { text: TEXT.SKIPPED(data.askId), answer: { askId: data.askId, skipped: true } };
      }
      return {
        text: TEXT.ANSWERED(data.askId, answerText(data.value)),
        answer: { askId: data.askId, ...(data.value === undefined ? {} : { value: data.value }) },
      };
    }
    case HumanControlKind.TAKEOVER:
      return { text: TEXT.TAKEOVER };
    case HumanControlKind.HANDBACK: {
      const changes = data.changes ?? [];
      if (0 === changes.length) {
        return { text: TEXT.HANDBACK };
      }
      return { text: TEXT.HANDBACK + TEXT.HANDBACK_CHANGES(changes), changes };
    }
    default:
      return undefined;
  }
}
