/**
 * Marks a mock payment as succeeded through the local HTTP endpoint.
 *
 * Usage:
 *   npm run payments:mock-succeed -- --paymentId pay_mock_xxx --baseUrl http://localhost:3000
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  const paymentId = arg('paymentId') ?? arg('id');
  const baseUrl = (arg('baseUrl') ?? 'http://localhost:3000').replace(/\/$/, '');
  if (!paymentId) {
    throw new Error('paymentId is required. Example: npm run payments:mock-succeed -- --paymentId pay_mock_xxx');
  }

  const response = await fetch(`${baseUrl}/payments/mock/succeed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentId }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Mock payment failed: ${response.status} ${text}`);
  }
  console.log(text);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
