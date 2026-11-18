function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function typeName(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesType(value, type) {
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return isPlainObject(value);
  if (type === 'null') return value === null;
  return typeof value === type;
}

function validateSchema(value, schema, field) {
  if (!isPlainObject(schema)) return '';

  if (Array.isArray(schema.enum) && !schema.enum.some(item => Object.is(item, value))) {
    return `${field} must be one of the allowed values`;
  }

  if (typeof schema.type === 'string' && !matchesType(value, schema.type)) {
    return `${field} must be ${schema.type === 'integer' || schema.type === 'object' || schema.type === 'array' ? `an ${schema.type}` : `a ${schema.type}`}`;
  }

  if (isPlainObject(value)) {
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) return `Missing required field: ${key}`;
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const error = validateSchema(value[key], child, key);
      if (error) return error;
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) return `Unexpected field: ${key}`;
      }
    } else if (isPlainObject(schema.additionalProperties)) {
      for (const key of Object.keys(value)) {
        if (Object.prototype.hasOwnProperty.call(properties, key)) continue;
        const error = validateSchema(value[key], schema.additionalProperties, key);
        if (error) return error;
      }
    }
  }

  if (Array.isArray(value) && isPlainObject(schema.items)) {
    for (let index = 0; index < value.length; index += 1) {
      const error = validateSchema(value[index], schema.items, `${field}[${index}]`);
      if (error) return error;
    }
  }

  if (typeof value === 'string') {
    if (Number.isInteger(schema.minLength) && value.length < schema.minLength) return `${field} is too short`;
    if (Number.isInteger(schema.maxLength) && value.length > schema.maxLength) return `${field} is too long`;
  }

  if (typeof value === 'number') {
    if (Number.isFinite(schema.minimum) && value < schema.minimum) return `${field} is too small`;
    if (Number.isFinite(schema.maximum) && value > schema.maximum) return `${field} is too large`;
  }

  return '';
}

function parseArguments(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { error: 'Arguments JSON is required' };

  let value;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return { error: `Invalid JSON: ${error.message}` };
  }
  if (!isPlainObject(value)) return { error: `Arguments must be an object, not ${typeName(value)}` };
  return { value };
}

export function validateToolArguments(tool, text) {
  const parsed = parseArguments(text);
  if (parsed.error) return { error: parsed.error };

  const error = validateSchema(parsed.value, tool?.parameters, 'arguments');
  if (error) return { error };
  return { value: parsed.value };
}

export function validateToolResult(tool, text, args) {
  if (typeof tool?.validateResult !== 'function') return { error: '' };
  try {
    const outcome = tool.validateResult(String(text ?? ''), args);
    if (outcome === false) return { error: 'Result is not valid for this tool' };
    if (typeof outcome === 'string' && outcome.trim()) return { error: outcome.trim() };
  } catch (error) {
    return { error: error?.message || 'Result is not valid for this tool' };
  }
  return { error: '' };
}

export function validateToolPart(tool, argumentsText, resultText, options = {}) {
  const checkArguments = options.checkArguments !== false;
  const checkResult = options.checkResult !== false;
  if (!tool) {
    return {
      argumentsError: checkArguments ? 'Unknown tool' : '',
      resultError: checkResult ? 'Unknown tool' : ''
    };
  }

  const parsed = parseArguments(argumentsText);
  let argumentsError = '';
  if (checkArguments) {
    argumentsError = parsed.error || validateSchema(parsed.value, tool.parameters, 'arguments');
  }

  let resultError = '';
  if (checkResult && !parsed.error) {
    resultError = validateToolResult(tool, resultText, parsed.value).error;
  }

  return { argumentsError, resultError };
}
