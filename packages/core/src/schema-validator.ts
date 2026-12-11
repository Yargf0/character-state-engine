export interface SchemaValidationError {
  keyword: string;
  path: string;
  message: string;
}

type Schema = Record<string, unknown>;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function validateJsonSchema(
  schemaValue: unknown,
  value: unknown,
  path = '$',
  rootSchema: unknown = schemaValue,
  depth = 0,
): SchemaValidationError[] {
  if (depth > 32) {
    return [{ keyword: 'depth', path, message: 'schema nesting exceeds 32 levels' }];
  }
  if (schemaValue === true) return [];
  if (schemaValue === false) {
    return [{ keyword: 'falseSchema', path, message: 'is rejected by the schema' }];
  }
  if (!isObject(schemaValue)) {
    return [];
  }
  const schema = schemaValue as Schema;
  const errors: SchemaValidationError[] = [];
  const error = (keyword: string, message: string) => {
    errors.push({ keyword, path, message });
  };

  if (typeof schema.$ref === 'string') {
    if (!schema.$ref.startsWith('#/')) {
      error('$ref', 'only local JSON Pointer references are allowed');
      return errors;
    }
    let target: unknown = rootSchema;
    for (const rawPart of schema.$ref.slice(2).split('/')) {
      const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~');
      if (!isObject(target) || !(part in target)) {
        error('$ref', 'local reference does not exist');
        return errors;
      }
      target = target[part];
    }
    return validateJsonSchema(target, value, path, rootSchema, depth + 1);
  }

  if ('const' in schema && !sameValue(value, schema.const)) {
    error('const', 'must equal the declared constant');
  }
  if (
    Array.isArray(schema.enum) &&
    !schema.enum.some((candidate) => sameValue(value, candidate))
  ) {
    error('enum', 'must be one of the declared values');
  }
  if (Array.isArray(schema.anyOf)) {
    const matches = schema.anyOf.some(
      (candidate) =>
        validateJsonSchema(candidate, value, path, rootSchema, depth + 1).length === 0,
    );
    if (!matches) {
      error('anyOf', 'must match at least one schema');
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter(
      (candidate) =>
        validateJsonSchema(candidate, value, path, rootSchema, depth + 1).length === 0,
    ).length;
    if (matches !== 1) {
      error('oneOf', 'must match exactly one schema');
    }
  }
  if (Array.isArray(schema.allOf)) {
    schema.allOf.forEach((candidate) => {
      errors.push(
        ...validateJsonSchema(candidate, value, path, rootSchema, depth + 1),
      );
    });
  }

  const expectedType = schema.type;
  if (typeof expectedType === 'string') {
    const typeMatches =
      (expectedType === 'null' && value === null) ||
      (expectedType === 'array' && Array.isArray(value)) ||
      (expectedType === 'object' && isObject(value)) ||
      (expectedType === 'integer' &&
        typeof value === 'number' &&
        Number.isInteger(value)) ||
      (expectedType === 'number' &&
        typeof value === 'number' &&
        Number.isFinite(value)) ||
      (expectedType === 'string' && typeof value === 'string') ||
      (expectedType === 'boolean' && typeof value === 'boolean');
    if (!typeMatches) {
      error('type', `must be ${expectedType}`);
      return errors;
    }
  }

  if (typeof value === 'string') {
    if (
      typeof schema.minLength === 'number' &&
      value.length < schema.minLength
    ) {
      error('minLength', `must contain at least ${schema.minLength} characters`);
    }
    if (
      typeof schema.maxLength === 'number' &&
      value.length > schema.maxLength
    ) {
      error('maxLength', `must contain at most ${schema.maxLength} characters`);
    }
    if (
      typeof schema.pattern === 'string'
    ) {
      try {
        if (!new RegExp(schema.pattern, 'u').test(value)) {
          error('pattern', 'must match the declared pattern');
        }
      } catch {
        error('pattern', 'declared pattern is invalid');
      }
    }
  }

  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      error('minimum', `must be at least ${schema.minimum}`);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      error('maximum', `must be at most ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      error('minItems', `must contain at least ${schema.minItems} items`);
    }
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) {
      error('maxItems', `must contain at most ${schema.maxItems} items`);
    }
    if (
      schema.uniqueItems === true &&
      new Set(value.map((item) => JSON.stringify(item))).size !== value.length
    ) {
      error('uniqueItems', 'must not contain duplicate items');
    }
    if (schema.items !== undefined) {
      value.forEach((item, index) => {
        errors.push(
          ...validateJsonSchema(
            schema.items,
            item,
            `${path}[${index}]`,
            rootSchema,
            depth + 1,
          ),
        );
      });
    }
  }

  if (isObject(value)) {
    const entries = Object.entries(value);
    if (
      typeof schema.minProperties === 'number' &&
      entries.length < schema.minProperties
    ) {
      error(
        'minProperties',
        `must contain at least ${schema.minProperties} properties`,
      );
    }
    if (
      typeof schema.maxProperties === 'number' &&
      entries.length > schema.maxProperties
    ) {
      error(
        'maxProperties',
        `must contain at most ${schema.maxProperties} properties`,
      );
    }
    const properties = isObject(schema.properties)
      ? schema.properties
      : {};
    for (const required of Array.isArray(schema.required)
      ? schema.required
      : []) {
      if (typeof required === 'string' && !(required in value)) {
        errors.push({
          keyword: 'required',
          path: `${path}.${required}`,
          message: 'is required',
        });
      }
    }
    for (const [key, child] of entries) {
      if (key in properties) {
        errors.push(
          ...validateJsonSchema(
            properties[key],
            child,
            `${path}.${key}`,
            rootSchema,
            depth + 1,
          ),
        );
      } else if (schema.additionalProperties === false) {
        errors.push({
          keyword: 'additionalProperties',
          path: `${path}.${key}`,
          message: 'is not allowed',
        });
      } else if (isObject(schema.additionalProperties)) {
        errors.push(
          ...validateJsonSchema(
            schema.additionalProperties,
            child,
            `${path}.${key}`,
            rootSchema,
            depth + 1,
          ),
        );
      }
    }
  }

  return errors;
}
