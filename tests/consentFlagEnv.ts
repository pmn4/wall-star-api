export type ConsentFlagSnapshot = {
  allow: string | undefined;
  nodeEnv: string | undefined;
};

export function snapshotConsentFlags(): ConsentFlagSnapshot {
  return {
    allow: process.env.ALLOW_UNVERIFIED_U13_CONSENT,
    nodeEnv: process.env.NODE_ENV,
  };
}

export function restoreConsentFlags(snapshot: ConsentFlagSnapshot): void {
  if (snapshot.allow === undefined) {
    delete process.env.ALLOW_UNVERIFIED_U13_CONSENT;
  } else {
    process.env.ALLOW_UNVERIFIED_U13_CONSENT = snapshot.allow;
  }
  if (snapshot.nodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = snapshot.nodeEnv;
  }
}

export function setAllowUnverifiedU13Consent(enabled: boolean): void {
  if (enabled) {
    process.env.ALLOW_UNVERIFIED_U13_CONSENT = "true";
  } else {
    delete process.env.ALLOW_UNVERIFIED_U13_CONSENT;
  }
}