import 'dotenv/config';
import { seedCatalog } from '../src/catalog/catalogService';
import { prisma } from '../src/db/prisma';

/** Idempotent seed of the services catalog (categories + default services). */
async function main(): Promise<void> {
  const result = await seedCatalog();
  // eslint-disable-next-line no-console
  console.log(`Catalog seeded: ${result.categories} categories, ${result.services} services.`);
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error('Catalog seed failed:', error);
  await prisma.$disconnect();
  process.exit(1);
});
