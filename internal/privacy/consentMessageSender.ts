export type ConsentRequestDelivery = {
  requestId: string;
  channel: "email" | "sms";
  destination: string;
  code: string;
  linkToken: string;
};

export type ConsentFollowupDelivery = {
  requestId: string;
  channel: "email" | "sms";
  destination: string;
  revokeToken: string;
};

export interface ConsentMessageSender {
  readonly available: boolean;
  sendConsentRequest(delivery: ConsentRequestDelivery): Promise<void>;
  sendFollowup(delivery: ConsentFollowupDelivery): Promise<void>;
}

/** Default production posture: no provider configured — start returns 503. */
export class DisabledConsentMessageSender implements ConsentMessageSender {
  readonly available = false;

  async sendConsentRequest(): Promise<void> {
    throw new Error("consent_delivery_unavailable");
  }

  async sendFollowup(): Promise<void> {
    throw new Error("consent_delivery_unavailable");
  }
}

/** Tests capture outbound messages without a real ESP/SMS provider. */
export class InMemoryConsentMessageSender implements ConsentMessageSender {
  readonly available = true;
  readonly consentRequests: ConsentRequestDelivery[] = [];
  readonly followups: ConsentFollowupDelivery[] = [];

  async sendConsentRequest(delivery: ConsentRequestDelivery): Promise<void> {
    this.consentRequests.push({ ...delivery });
  }

  async sendFollowup(delivery: ConsentFollowupDelivery): Promise<void> {
    this.followups.push({ ...delivery });
  }

  clear(): void {
    this.consentRequests.length = 0;
    this.followups.length = 0;
  }
}

export function createConsentMessageSenderFromEnv(): ConsentMessageSender {
  const mode = process.env.CONSENT_MESSAGE_SENDER?.trim().toLowerCase();
  if (mode === "memory") {
    return getTestConsentMessageSender();
  }
  return new DisabledConsentMessageSender();
}

let testSender: InMemoryConsentMessageSender | null = null;

export function getTestConsentMessageSender(): InMemoryConsentMessageSender {
  if (!testSender) {
    testSender = new InMemoryConsentMessageSender();
  }
  return testSender;
}

export function resetTestConsentMessageSenderForTests(): void {
  testSender = null;
}
