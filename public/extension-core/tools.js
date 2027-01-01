import { reactive } from 'vue';
import { isPlainObject } from '../primitives.js';

export const registeredTools = reactive([]);

const TOOL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const TOOL_GROUP_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_SELECTION_KEY = /^(?:group|tool):[a-z0-9][a-z0-9_-]{0,63}$/;

function schemaType(schema) {
  if (!isPlainObject(schema)) return '';
  if (typeof schema.type === 'string') {
    if (schema.type === 'array' && isPlainObject(schema.items) && typeof schema.items.type === 'string') {
      return `array<${schema.items.type}>`;
    }
    return schema.type;
  }
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  return '';
}

function schemaValues(schema) {
  return Array.isArray(schema?.enum)
    ? schema.enum.map(value => (typeof value === 'string' ? value : JSON.stringify(value)))
    : [];
}

function schemaDefault(schema) {
  return schema?.default === undefined ? '' : JSON.stringify(schema.default);
}

function toolParameterRows(schema, prefix = '', depth = 0, rows = []) {
  if (!isPlainObject(schema) || !isPlainObject(schema.properties)) return rows;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const [key, value] of Object.entries(schema.properties)) {
    if (!isPlainObject(value)) continue;
    const name = prefix ? `${prefix}.${key}` : key;
    rows.push({
      key: `${name}:${depth}`,
      name,
      depth,
      type: schemaType(value),
      required: required.has(key),
      description: typeof value.description === 'string' ? value.description : '',
      values: schemaValues(value),
      fallback: schemaDefault(value)
    });
    toolParameterRows(value, name, depth + 1, rows);
    if (isPlainObject(value.items)) toolParameterRows(value.items, `${name}[]`, depth + 1, rows);
  }
  return rows;
}

export function normalizeToolOverrides(value) {
  if (!isPlainObject(value)) return {};
  const overrides = {};
  for (const [key, enabled] of Object.entries(value)) {
    if (TOOL_SELECTION_KEY.test(key) && typeof enabled === 'boolean') overrides[key] = enabled;
  }
  return overrides;
}

export function normalizeToolGroups(value) {
  if (!isPlainObject(value)) return {};
  const groups = {};
  for (const [id, state] of Object.entries(value)) {
    if (!TOOL_GROUP_ID.test(id) || !isPlainObject(state)) continue;
    if (typeof state.enabled !== 'boolean' || typeof state.individual !== 'boolean') continue;
    groups[id] = { enabled: state.enabled, individual: state.individual };
  }
  return groups;
}

export function toolOverridesFromSettings(settings) {
  return normalizeToolOverrides(settings?.tools?.overrides);
}

export function toolDefinitionViews(tools, sources) {
  const inlineNames = new Set();
  for (const source of Array.isArray(sources) ? sources : []) {
    if (source?.inline === true && typeof source.name === 'string') inlineNames.add(source.name);
  }
  return (Array.isArray(tools) ? tools : []).map(tool => {
    const fn = isPlainObject(tool?.function) ? tool.function : {};
    const name = typeof fn.name === 'string' ? fn.name : '';
    return {
      name,
      type: typeof tool?.type === 'string' ? tool.type : '',
      description: typeof fn.description === 'string' ? fn.description : '',
      parameters: toolParameterRows(fn.parameters),
      inline: inlineNames.has(name)
    };
  });
}

export function registerTool(tool) {
  if (!isPlainObject(tool)) throw new Error('Tool must be an object');

  const id = typeof tool.id === 'string' ? tool.id.trim() : '';
  if (!TOOL_ID.test(id)) throw new Error('Tool id must use lowercase letters, numbers, dashes, and underscores');

  const name = typeof tool.name === 'string' && tool.name.trim() ? tool.name.trim() : id;
  if (!TOOL_NAME.test(name)) throw new Error('Tool name must use letters, numbers, dashes, and underscores');

  const description = typeof tool.description === 'string' ? tool.description.trim() : '';
  if (!description) throw new Error('Tool description is required');
  const summary = typeof tool.summary === 'string' ? tool.summary.trim() : '';
  const pendingLabel = typeof tool.pendingLabel === 'string' ? tool.pendingLabel.trim() : '';
  if (tool.pendingLabel !== undefined && typeof tool.pendingLabel !== 'string') {
    throw new Error('Tool pendingLabel must be a string');
  }
  const inlineExample = typeof tool.inlineExample === 'string' ? tool.inlineExample.trim() : '';
  if (tool.inlineExample !== undefined && typeof tool.inlineExample !== 'string') {
    throw new Error('Tool inlineExample must be a string');
  }

  if (!isPlainObject(tool.parameters)) throw new Error('Tool parameters must be a JSON schema object');
  if (typeof tool.execute !== 'function') throw new Error('Tool execute must be a function');
  if (tool.hidden !== undefined && typeof tool.hidden !== 'boolean') throw new Error('Tool hidden must be a boolean');
  if (tool.inline !== undefined && typeof tool.inline !== 'boolean') throw new Error('Tool inline must be a boolean');
  if (tool.inlineDisplay !== undefined && typeof tool.inlineDisplay !== 'boolean') {
    throw new Error('Tool inlineDisplay must be a boolean');
  }
  if (tool.blockBreak !== undefined && typeof tool.blockBreak !== 'boolean') throw new Error('Tool blockBreak must be a boolean');
  if (tool.stripFromDisplay !== undefined && typeof tool.stripFromDisplay !== 'boolean') {
    throw new Error('Tool stripFromDisplay must be a boolean');
  }
  if (tool.stripFromHistory !== undefined && typeof tool.stripFromHistory !== 'boolean') {
    throw new Error('Tool stripFromHistory must be a boolean');
  }
  if (tool.duplicateOpenPolicy !== undefined && !['literal', 'restart'].includes(tool.duplicateOpenPolicy)) {
    throw new Error('Tool duplicateOpenPolicy must be literal or restart');
  }
  if (tool.partialPreview !== undefined && typeof tool.partialPreview !== 'boolean') {
    throw new Error('Tool partialPreview must be a boolean');
  }
  if (tool.core !== undefined && typeof tool.core !== 'boolean') throw new Error('Tool core must be a boolean');
  if (tool.enabledByDefault !== undefined && typeof tool.enabledByDefault !== 'boolean') {
    throw new Error('Tool enabledByDefault must be a boolean');
  }
  if (tool.include !== undefined && typeof tool.include !== 'function') throw new Error('Tool include must be a function');
  if (tool.validateResult !== undefined && typeof tool.validateResult !== 'function') {
    throw new Error('Tool validateResult must be a function');
  }
  if (tool.preview !== undefined && typeof tool.preview !== 'function') {
    throw new Error('Tool preview must be a function');
  }
  if (tool.speechText !== undefined && typeof tool.speechText !== 'function') {
    throw new Error('Tool speechText must be a function');
  }

  const componentType = typeof tool.component;
  if (tool.component !== undefined && (componentType !== 'object' || !tool.component) && componentType !== 'function') {
    throw new Error('Tool component must be a Vue component');
  }

  let group = null;
  if (tool.group !== undefined) {
    if (!isPlainObject(tool.group)) throw new Error('Tool group must be an object');
    const groupId = typeof tool.group.id === 'string' ? tool.group.id.trim() : '';
    if (!TOOL_GROUP_ID.test(groupId)) throw new Error('Tool group id must use lowercase letters, numbers, dashes, and underscores');
    const groupName = typeof tool.group.name === 'string' && tool.group.name.trim() ? tool.group.name.trim() : groupId;
    const groupDescription = typeof tool.group.description === 'string' ? tool.group.description.trim() : '';
    const groupSummary = typeof tool.group.summary === 'string' ? tool.group.summary.trim() : '';
    group = {
      id: groupId,
      name: groupName,
      description: groupDescription,
      summary: groupSummary
    };
  }

  if (registeredTools.some(item => item.id === id)) throw new Error(`Duplicate tool id: ${id}`);
  if (registeredTools.some(item => item.name === name)) throw new Error(`Duplicate tool name: ${name}`);

  const item = {
    id,
    name,
    description,
    summary,
    pendingLabel,
    inlineExample,
    parameters: tool.parameters,
    execute: tool.execute,
    validateResult: tool.validateResult,
    preview: tool.preview,
    speechText: tool.speechText,
    component: tool.component,
    group,
    hidden: tool.hidden === true,
    inline: tool.inline === true,
    inlineDisplay: tool.inlineDisplay === true,
    blockBreak: tool.blockBreak === true,
    ...(typeof tool.stripFromDisplay === 'boolean' ? { stripFromDisplay: tool.stripFromDisplay } : {}),
    ...(typeof tool.stripFromHistory === 'boolean' ? { stripFromHistory: tool.stripFromHistory } : {}),
    ...(typeof tool.duplicateOpenPolicy === 'string' ? { duplicateOpenPolicy: tool.duplicateOpenPolicy } : {}),
    partialPreview: tool.partialPreview === true,
    core: tool.core === true,
    enabledByDefault: tool.enabledByDefault === true,
    include: tool.include
  };
  registeredTools.push(item);

  return () => {
    const index = registeredTools.indexOf(item);
    if (index !== -1) registeredTools.splice(index, 1);
  };
}
