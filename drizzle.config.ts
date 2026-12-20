import { defineConfig } from 'drizzle-kit'

// Generating migrations needs no database. Applying them (drizzle-kit migrate) uses the
// direct connection, which only the operator has locally (design §12.4).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? '',
  },
  strict: true,
})
