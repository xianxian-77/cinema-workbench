import contract from './production-command-schema.json';
import type {ProductionAction, ProductionPayload, ProductionResult} from './production-commands';

interface Schema {
  type?: string;
  const?: string | number | boolean;
  $ref?: string;
  anyOf?: Schema[];
  not?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  prefixItems?: Schema[];
  minItems?: number;
  maxItems?: number;
  additionalProperties?: Schema;
}
const definitions: Record<string, Schema> = contract.definitions;
const commands: Record<ProductionAction, {payload: Schema; result: Schema}> = contract.commands;

function issue(schema: Schema, value: unknown, path: string, depth = 0): string | undefined {
  if (depth > 100) return `${path} 层级过深`;
  if (schema.$ref) {
    const target = definitions[schema.$ref];
    if (!target) throw new Error(`制作命令结构缺少定义：${schema.$ref}`);
    return issue(target, value, path, depth + 1);
  }
  if (schema.not) return `${path} 不允许提供值`;
  if (Object.hasOwn(schema, 'const')) return value === schema.const ? undefined : `${path} 取值无效`;
  if (schema.anyOf) {
    const failures=schema.anyOf.map(candidate => issue(candidate, value, path, depth + 1));
    if(failures.some(failure => failure === undefined))return undefined;
    const detail=failures.filter((failure): failure is string => Boolean(failure)).sort((left,right)=>right.length-left.length)[0];
    return `${path} 取值或结构无效${detail?`（${detail}）`:''}`;
  }
  if (schema.type === 'undefined') return value === undefined ? undefined : `${path} 须为空`;
  if (schema.type === 'null') return value === null ? undefined : `${path} 须为 null`;
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${path} 须为数组`;
    if (schema.minItems !== undefined && value.length < schema.minItems || schema.maxItems !== undefined && value.length > schema.maxItems) return `${path} 数量无效`;
    for (let index = 0; index < value.length; index++) {
      const child = schema.prefixItems?.[index] || schema.items;
      if (child) {const error = issue(child, value[index], `${path}[${index}]`, depth + 1); if (error) return error;}
    }
  } else if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${path} 须为对象`;
    const object = value as Record<string, unknown>;
    for (const key of schema.required || []) if (!Object.hasOwn(object, key)) return `${path}.${key} 缺失`;
    for (const [key, entry] of Object.entries(object)) {
      const child = Object.hasOwn(schema.properties || {}, key) ? schema.properties![key] : schema.additionalProperties;
      if (child) {const error = issue(child, entry, `${path}.${key}`, depth + 1); if (error) return error;}
    }
  } else if (schema.type && (typeof value !== schema.type || schema.type === 'number' && !Number.isFinite(value))) return `${path} 须为${schema.type}`;
  return undefined;
}

export function parseProductionPayload<Action extends ProductionAction>(action: Action, value: unknown): ProductionPayload<Action> {
  if (!Object.hasOwn(commands, action)) throw new Error('不支持的制作操作');
  const error = issue(commands[action].payload, value, 'payload');
  if (error) throw new Error(`制作参数无效：${error}`);
  return value as ProductionPayload<Action>;
}

export function parseProductionResult<Action extends ProductionAction>(action: Action, value: unknown): ProductionResult<Action> {
  if (!Object.hasOwn(commands, action)) throw new Error('不支持的制作操作');
  const error = issue(commands[action].result, value, 'result');
  if (error) throw new Error(`制作结果格式无效（${action}）：${error}`);
  return value as ProductionResult<Action>;
}

export function productionCommandFields(action:ProductionAction):Array<{name:string;required:boolean;schema:Record<string,unknown>}> {
  const payload=commands[action].payload;
  const object=payload.$ref?definitions[payload.$ref]:payload;
  if(!object?.properties)throw new Error(`制作命令缺少对象参数：${action}`);
  const expand=(value:unknown,seen=new Set<string>()):unknown=>{
    if(Array.isArray(value))return value.map(entry=>expand(entry,seen));
    if(!value||typeof value!=='object')return value;
    const item=value as Record<string,unknown>;
    if(typeof item.$ref==='string'){
      if(seen.has(item.$ref))throw new Error('工具参数不能包含递归结构');
      return expand(definitions[item.$ref],new Set([...seen,item.$ref]));
    }
    if(item.type==='undefined')return undefined;
    return Object.fromEntries(Object.entries(item).map(([key,entry])=>[key,key==='anyOf'&&Array.isArray(entry)?entry.filter(option=>option?.type!=='undefined').map(option=>expand(option,seen)):expand(entry,seen)]));
  };
  return Object.entries(object.properties).map(([name,schema])=>({name,required:!!object.required?.includes(name),schema:expand(schema) as Record<string,unknown>}));
}

export function validateProductionCommandField(action:ProductionAction,name:string,value:unknown):unknown {
  const payload=commands[action].payload,object=payload.$ref?definitions[payload.$ref]:payload;
  const schema=object.properties?.[name];
  if(!schema)throw new Error(`未知制作参数：${action}.${name}`);
  const error=issue(schema,value,name);
  if(error)throw new Error(`制作参数无效：${error}`);
  return value;
}
