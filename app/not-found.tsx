import Link from 'next/link';
import { Button, Glass } from 'open-glass-ui';
import { SiteHeader } from '@/components/SiteHeader';

export default function NotFound() {
  return (
    <>
      <SiteHeader brandHeading={false} />
      <Glass as="main" className="panel mx-auto max-w-xl p-8 text-center">
        <h1 className="text-xl font-semibold text-[#0F1E33]">Not in your vault</h1>
        <p className="mt-2 text-sm text-[#4E6784]">That receipt does not exist, or the link is not right.</p>
        <Button as={Link} href="/" variant="primary" className="!mt-6">
          Back to vault
        </Button>
      </Glass>
    </>
  );
}
