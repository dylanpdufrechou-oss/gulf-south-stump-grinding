import type { Metadata } from "next";
import Container from "@/components/Container";
import PageHero from "@/components/PageHero";
import QuoteForm from "@/components/QuoteForm";
import { CallButton, TextButton } from "@/components/CtaButtons";
import { business } from "@/lib/site-config";
import { JsonLd, breadcrumbSchema } from "@/lib/schema";

export const metadata: Metadata = {
  title: "Contact Us — Get a Free Quote",
  description:
    "Request a free stump grinding quote from Gulf South Stump Grinding. Call, text, or send your details online.",
  alternates: { canonical: "/contact" },
};

function formatTime(time24: string) {
  const [hours, minutes] = time24.split(":").map(Number);
  const period = hours >= 12 ? "PM" : "AM";
  const hour12 = hours % 12 || 12;
  return `${hour12}:${String(minutes).padStart(2, "0")} ${period}`;
}

export default function ContactPage() {
  return (
    <>
      <JsonLd data={breadcrumbSchema([
        { name: "Home", url: business.url },
        { name: "Contact", url: `${business.url}/contact` },
      ])} />

      <PageHero
        title="Get a Free Quote"
        description="Call, text, or send us your details below — we typically respond the same day."
        breadcrumbs={[{ name: "Home", href: "/" }, { name: "Contact" }]}
      />

      <section className="py-20">
        <Container className="grid lg:grid-cols-3 gap-12">
          <div className="lg:col-span-2 bg-white rounded-xl border border-black/10 p-6 sm:p-8">
            <h2 className="font-display italic -skew-x-[9deg] tracking-wide text-2xl text-ink-500 mb-2">
              <span className="text-brand-500">Request</span> a Free Quote
            </h2>
            <p className="mb-6 text-sm text-ink-500/70">
              Stump grinding, surface root removal, and small tree and shrub removal. If the form
              doesn&apos;t go through, call or text {business.phoneDisplay} — your details stay on the page.
            </p>
            <QuoteForm />
          </div>

          <div>
            <div className="rounded-xl bg-brand-50 border border-brand-100 p-5">
              <p className="font-heading font-bold text-sm uppercase tracking-wide text-brand-600">
                Fastest Way to a Quote
              </p>
              <p className="mt-2 text-sm text-ink-500/70">
                Skip the form — text a photo of your stump and we&apos;ll reply with a price,
                usually the same day.
              </p>
              <TextButton variant="solid" className="mt-4 w-full" />
            </div>

            <h2 className="mt-8 font-display italic -skew-x-[9deg] tracking-wide text-xl text-ink-500">
              <span className="text-brand-500">Prefer</span> to Talk?
            </h2>
            <div className="mt-4 flex flex-col gap-3">
              <CallButton className="!bg-ink-500 hover:!bg-ink-700 !text-white" />
            </div>

            <div className="mt-8 text-sm text-ink-500/70 space-y-1">
              <p className="font-semibold text-ink-500">Email</p>
              <a href={`mailto:${business.email}`} className="hover:text-brand-600">
                {business.email}
              </a>
            </div>

            <div className="mt-8 text-sm text-ink-500/70 space-y-1">
              <p className="font-semibold text-ink-500">Hours</p>
              {business.hours.map((h) => (
                <p key={h.day}>
                  {h.day}: {formatTime(h.opens)} – {formatTime(h.closes)}
                </p>
              ))}
            </div>

            <div className="mt-8 text-sm text-ink-500/70">
              <p className="font-semibold text-ink-500">Service Area</p>
              <p className="mt-1">Florida Parishes &amp; South Mississippi</p>
            </div>
          </div>
        </Container>
      </section>
    </>
  );
}
