import { defineConfig } from 'prisma/config';

// The CLI (migrations) connects as the schema owner. The API never uses this URL:
// it connects through APP_DATABASE_URL as the restricted, RLS-bound role.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATION_DATABASE_URL ?? '' },
});
