// Tier 1: configuration security defaults fail closed.
import { test, expect } from 'bun:test';
import defaults from '../../dovetail.config.ts';
import { validateConfig } from '../../core/lib/validate.ts';
import { migrateFromEnvironment } from '../../scripts/migrate.ts';
test('approved defaults validate and switches remain editable',function editableSwitches(): void {
  const config=structuredClone(defaults);
  config.roles.adminManagesAdmins=false;
  config.permissions.membersViewOtherMembers=false;
  config.limits.overrides={logging:{guest_visit:{enabled:false,retentionDays:90}}};
  expect(validateConfig(config)).toEqual(config);
});

test('obsolete logging switches fail validation', function obsoleteLoggingSwitches(): void {
  for (const field of ['guestVisits', 'permissionDenials'])
    expect(function validateObsoleteSwitch(): void {
      validateConfig({ ...defaults, logging: { ...defaults.logging, [field]: false } });
    }).toThrow();
});
test('invalid settings and weakened security are rejected',()=>{

  const changes: Array<(c: import('../helpers/runtime.ts').MalformedInput<import('../../core/lib/validate.ts').DovetailConfig>) => unknown>=[
    c=>c.uid.codes.member='001',c=>c.uid.codes.member='bad-code',c=>c.uid.timezone='Mars/City',
    c=>c.uid.accountWidth=0,c=>c.roles.password.algorithm='plaintext',c=>c.session.cookie.secure=false,
    c=>c.session.csrf=false,c=>c.logging.authenticationEvents=false,c=>c.limits.overrides={logging:{mandatory:{sampling:0.5}}},
    c=>c.session.expiry.IT.absoluteSeconds=100000,c=>c.session.expiry.member.idleSeconds=100000,
    c=>c.logging.retentionDays=-1,c=>c.extra='unknown',
  ];
  for(const change of changes){const config=structuredClone(defaults);change(config);expect(()=>validateConfig(config)).toThrow();}
});
test('migrations never substitute the runtime pooled URL',async()=>{
  await expect(migrateFromEnvironment({DATABASE_URL:'postgres://runtime.invalid/test'})).rejects.toThrow('DATABASE_URL_DIRECT');
});

test('fixed hierarchy and mandatory logging rules are not developer settings', function fixedPolicies(): void {
  const config = validateConfig(structuredClone(defaults));
  expect(config.roles).not.toHaveProperty('hierarchy');
  for (const field of ['postActions', 'authenticationEvents', 'retentionDays'])
    expect(config.logging).not.toHaveProperty(field);
  expect(config.limits.overrides).not.toHaveProperty('logging.mandatory');
});
