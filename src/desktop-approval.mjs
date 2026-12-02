function validText(text, max) {
    return typeof text === 'string' && text.trim() && text.length <= max;
}

export function desktopApprovalForm({ message, requestedSchema: schema, mode, url }) {
    if ((mode !== undefined && mode !== 'form') || url || !validText(message, 4000) ||
        schema?.type !== 'object' || !schema.properties || typeof schema.properties !== 'object' ||
        Array.isArray(schema.properties)) return;
    const fields = Object.entries(schema.properties);
    const [key, field] = fields[0] ?? [];
    const options = !field ? [] : Array.isArray(field.oneOf) ?
        field.oneOf.map(option => [option?.const, option?.title]) :
        Array.isArray(field.enum) ? field.enum.map((value, index) => [value, field.enumNames?.[index] ?? value]) : [];
    if (fields.length > 1 || (fields.length && (field?.type !== 'string' || !options.length)) ||
        (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(name => name !== key))) ||
        options.length > 12 || options.some(([value, label]) => !validText(value, 256) || !validText(label, 256)) ||
        new Set(options.map(([value]) => value)).size !== options.length ||
        new Set(options.map(([, label]) => label.trim())).size !== options.length) return;

    return {
        message, choices: options.map(([, label]) => label),
        answer(decision, choice) {
            if (decision === 'submit') {
                if (!options.length && choice === undefined) return { action: 'accept' };
                if (Number.isInteger(choice) && choice >= 0 && choice < options.length) {
                    return { action: 'accept', content: { [key]: options[choice][0] } };
                }
            }
            if (choice === undefined && decision === 'decline') return { action: 'decline' };
            if (choice === undefined && decision === 'dismiss') return { action: 'cancel' };
        }
    };
}
