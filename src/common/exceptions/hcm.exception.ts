export abstract class HcmException extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable: boolean,
    public readonly correlationId?: string,
  ) {
    super(message);
  }
}

export class HcmTransientException extends HcmException {
  constructor(message: string, code = 'HCM_TRANSIENT_FAILURE', correlationId?: string) {
    super(message, code, true, correlationId);
  }
}

export class HcmBusinessException extends HcmException {
  constructor(message: string, code = 'HCM_BUSINESS_FAILURE', correlationId?: string) {
    super(message, code, false, correlationId);
  }
}
