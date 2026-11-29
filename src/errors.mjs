export class WorkbenchError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

export function requireValue(condition, message, code = 'INVALID_INPUT') {
    if (!condition) throw new WorkbenchError(code, message);
}
