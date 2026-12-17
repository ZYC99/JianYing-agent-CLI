export class BlueprintKitError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'BlueprintKitError';
    this.code = code;
    Object.assign(this, extra);
  }
}
