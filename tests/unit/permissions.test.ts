// Tier 1: grant vocabulary, wildcard bounds and password costs fail closed.
import { test, expect } from 'bun:test';
import defaults from '../../dovetail.config.ts';
import { validateConfig } from '../../core/lib/validate.ts';
import { ConfigurationError } from '../../core/errors/index.ts';
import { canDelegate, effectiveActions } from '../../core/rbac/policy-engine.ts';
test('valid restrictive subsets and explicit wildcard overrides', () => {
  const config=structuredClone(defaults);
  config.permissions.grants.admin={'*':['view'],accounts:['view','create'],private:[]};
  config.roles.subsets.board={grants:{news:['view'],accounts:['view']}};
  expect(validateConfig(config)).toEqual(config);
});
test('subset excess identifies subset, module and action', () => {
  for (const [base,subset,module,action] of  ([
    [{news:['view']},{news:['update']},'news','update'],
    [{news:['view']},{'*':['view']},'*','view'],
    [{'*':['view'],private:[]},{'*':['view']},'private','view'],
  ] as Array<[import('../../core/lib/validate.ts').GrantMap, import('../../core/lib/validate.ts').GrantMap, string, string]>)) {
    const config=structuredClone(defaults);
    config.permissions.grants.admin=base;
    config.roles.subsets.board={grants:subset};
    let error; try { validateConfig(config); } catch(cause) {error= (cause as Error);}
    expect( (error as Error).message).toContain('board');
    expect( (error as Error).message).toContain(module);
    expect( (error as Error).message).toContain(action);
  }
});
test('malformed grants and weakened password settings are rejected', () => {
  for (const change of  ([
    c=>c.permissions.grants.root={news:['view']},
    c=>c.permissions.grants.member={news:['purge']},
    c=>c.permissions.grants.member={news:['view','view']},
    c=>c.roles.subsets.board={extra:true,grants:{}},
    c=>c.permissions.modules.news={membersViewOtherMembers:'yes'},
    c=>c.roles.password.memoryCost=1024,c=>c.roles.password.timeCost=1,
    c=>c.roles.password.maximumBytes=8,
  ] as Array<(c: import('../helpers/runtime.ts').MalformedInput<import('../../core/lib/validate.ts').DovetailConfig>) => unknown>)) {
    const config=structuredClone(defaults); change(config);
    expect(()=>validateConfig(config)).toThrow();
  }
});

for (const role of ['IT', 'admin', 'member', 'view-only'] as const) {
  test('explicitly undefined grant entry identifies permissions.grants.' + role, () => {
    const config = structuredClone(defaults);
    config.permissions.grants[role] = undefined;
    let error: unknown;
    try { validateConfig(config); } catch (cause) { error = cause; }
    expect(error).toBeInstanceOf(ConfigurationError);
    expect((error as Error).message).toContain('permissions.grants.' + role);
    expect((error as Error).message).toContain('omit the role or use an empty grant map');
  });
}

test('omitted role grants remain accepted and delegation does not throw', () => {
  const input=structuredClone(defaults);delete input.permissions.grants.admin;
  const config = validateConfig(input);
  expect(Object.hasOwn(config.permissions.grants, 'admin')).toBe(false);
  expect(canDelegate({ role: 'admin' }, { role: 'admin' }, config)).toBe(true);
});

test('empty role grant maps remain accepted', () => {
  const config = structuredClone(defaults);
  config.permissions.grants.admin = {};
  expect(validateConfig(config)).toEqual(config);
});

test('empty module action arrays remain accepted', () => {
  const config = structuredClone(defaults);
  config.permissions.grants.admin = { news: [] };
  expect(validateConfig(config)).toEqual(config);
});

test('validated grants preserve exact wildcard precedence and subset intersections', () => {
  const config = structuredClone(defaults);
  config.permissions.grants.admin = { '*': ['view', 'update'], private: [], news: ['view'] };
  config.roles.subsets.board = { grants: { '*': ['view'], private: [] } };
  const validated = validateConfig(config);
  expect(effectiveActions({ role: 'admin' }, 'other', validated)).toEqual(['view', 'update']);
  expect(effectiveActions({ role: 'admin' }, 'news', validated)).toEqual(['view']);
  expect(effectiveActions({ role: 'admin' }, 'private', validated)).toEqual([]);
  expect(effectiveActions({ role: 'admin', subset: 'board' }, 'other', validated)).toEqual(['view']);
  expect(effectiveActions({ role: 'admin', subset: 'board' }, 'private', validated)).toEqual([]);
  config.roles.subsets.board.grants.news = ['update'];
  expect(() => validateConfig(config)).toThrow('Subset "board" exceeds admin grant: module "news", action "update"');
});
