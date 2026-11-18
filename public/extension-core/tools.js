import { reactive } from 'vue';

export const registeredTools = reactive([]);

const TOOL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const TOOL_GROUP_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

  if (!isPlainObject(tool.parameters)) throw new Error('Tool parameters must be a JSON schema object');
  if (typeof tool.execute !== 'function') throw new Error('Tool execute must be a function');
  if (tool.hidden !== undefined && typeof tool.hidden !== 'boolean') throw new Error('Tool hidden must be a boolean');
  if (tool.validateResult !== undefined && typeof tool.validateResult !== 'function') {
    throw new Error('Tool validateResult must be a function');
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
    group = { id: groupId, name: groupName, description: groupDescription, summary: groupSummary };
  }

  if (registeredTools.some(item => item.id === id)) throw new Error(`Duplicate tool id: ${id}`);
  if (registeredTools.some(item => item.name === name)) throw new Error(`Duplicate tool name: ${name}`);

  const item = {
    id,
    name,
    description,
    summary,
    pendingLabel,
    parameters: tool.parameters,
    execute: tool.execute,
    validateResult: tool.validateResult,
    component: tool.component,
    group,
    hidden: tool.hidden === true
  };
  registeredTools.push(item);

  return () => {
    const index = registeredTools.indexOf(item);
    if (index !== -1) registeredTools.splice(index, 1);
  };
}
