import {
  createConsentMessageSenderFromEnv,
  type ConsentMessageSender,
} from "../../internal/privacy/consentMessageSender.js";

let sender: ConsentMessageSender | null = null;

export function getConsentMessageSender(): ConsentMessageSender {
  if (!sender) {
    sender = createConsentMessageSenderFromEnv();
  }
  return sender;
}

/** Tests may reset after env changes. */
export function resetConsentMessageSenderForTests(): void {
  sender = null;
}
