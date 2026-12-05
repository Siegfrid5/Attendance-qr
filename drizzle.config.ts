// Generate schema migrations offline; applying them is handled by scripts/migrate.
export default { dialect: 'postgresql', schema: './db/schema/index.ts', out: './db/migrations' };
