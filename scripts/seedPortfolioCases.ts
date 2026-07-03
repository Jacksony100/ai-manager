import 'dotenv/config';
import { seedPortfolioCases } from '../src/portfolio/portfolioService';
import { prisma } from '../src/db/prisma';

/** Idempotent seed of the portfolio cases from example.com (spec §5). */
async function main(): Promise<void> {
  const result = await seedPortfolioCases();
  // eslint-disable-next-line no-console
  console.log(`Portfolio seeded: ${result.cases} cases.`);
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error('Portfolio seed failed:', error);
  await prisma.$disconnect();
  process.exit(1);
});
