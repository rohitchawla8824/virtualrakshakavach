import { ArrowLeft, Headphones, Mail, MapPin, Phone } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BUSINESS_CONTACT } from './contact-info';

const phone = {
  label: 'Contact number',
  value: BUSINESS_CONTACT.phone,
  href: BUSINESS_CONTACT.phoneHref,
  icon: Phone,
};
const email = {
  label: 'Email',
  value: BUSINESS_CONTACT.email,
  href: BUSINESS_CONTACT.emailHref,
  icon: Mail,
};

const contactItems: {
  label: string;
  value: string;
  href: string;
  icon: typeof Phone;
  detail?: string;
  external?: boolean;
}[] = [
  phone,
  email,
  {
    label: 'Helpline',
    value: BUSINESS_CONTACT.helpline,
    href: BUSINESS_CONTACT.helplineHref,
    icon: Headphones,
    detail: `Hours: ${BUSINESS_CONTACT.hours}`,
  },
  {
    label: 'Office address',
    value: BUSINESS_CONTACT.address,
    href: BUSINESS_CONTACT.mapsHref,
    icon: MapPin,
    external: true,
  },
];

export function LoginContactLinks() {
  return (
    <div className="mt-2 border-t border-white/10 text-sm">
      <ul aria-label="Business contact" className="flex flex-wrap gap-x-3">
        {[phone, email].map(({ label, href, value, icon: Icon }) => (
          <li key={label} className="min-w-0">
            <a
              href={href}
              aria-label={`${label}: ${value}`}
              className="flex min-h-11 items-center gap-2 rounded-md text-white/75 hover:text-white hover:underline"
            >
              <Icon size={16} aria-hidden="true" className="shrink-0 text-rose-400" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
            </a>
          </li>
        ))}
        <li>
          <Link
            to="/contact"
            className="flex min-h-11 items-center rounded-md font-medium text-rose-300 hover:underline"
          >
            Contact us
          </Link>
        </li>
      </ul>
    </div>
  );
}

export function BusinessContactPage() {
  return (
    <main className="min-h-[100dvh] bg-surface px-4 py-5 text-slate-900 sm:px-8 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <Link
          to="/login"
          className="inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-semibold text-action hover:underline"
        >
          <ArrowLeft size={16} aria-hidden="true" /> Back to sign in
        </Link>
        <h1 className="mb-5 mt-3 text-3xl font-bold tracking-tight text-navy sm:text-4xl">
          Contact us
        </h1>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {contactItems.map(({ label, href, value, icon: Icon, detail, external }) => (
            <li key={label} className="min-w-0">
              <a
                href={href}
                target={external ? '_blank' : undefined}
                rel={external ? 'noreferrer' : undefined}
                className="flex h-full items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 hover:border-rose-300 sm:p-5"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-rose-50 text-action">
                  <Icon size={18} aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-slate-500">{label}</span>
                  <span className="mt-1 block font-medium leading-snug [overflow-wrap:anywhere]">
                    {value}
                  </span>
                  {detail && <span className="mt-2 block text-sm text-slate-600">{detail}</span>}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
