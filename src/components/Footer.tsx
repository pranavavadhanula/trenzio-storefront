import React from 'react';
import { Link } from 'react-router-dom';

type FooterNavigationLink =
  | { kind: 'route'; label: string; to: string }
  | { kind: 'anchor'; label: string; href: string };

type FooterNavigationGroup = {
  id: string;
  title: string;
  links: FooterNavigationLink[];
};

const standardPillars = [
  {
    name: 'FABRIC & CONSTRUCTION',
    title: 'Made to Hold Its Form',
    description:
      'Premium combed cotton, bio-washed French terry and pure cotton jersey. Selected for their softness, structure and lasting comfort.',
  },
  {
    name: 'DELIVERY & DISPATCH',
    title: 'Considered. Packed. Delivered.',
    description:
      'Orders prepared within 24 hours, with tracked express delivery across India and to international destinations.',
  },
  {
    name: 'EXCHANGES & RETURNS',
    title: 'The Right Fit, Always.',
    description:
      'Enjoy a 7-day exchange window, with eligible returns and size exchanges managed through your Trevori account.',
  },
  {
    name: 'MATERIALS & RESPONSIBILITY',
    title: 'A More Considered Approach',
    description:
      'Natural cotton fibres, carefully selected dyes and recyclable, compostable packaging — with a focus on more considered material choices.',
  },
];

const navigationGroups: FooterNavigationGroup[] = [
  {
    id: 'explore',
    title: 'Explore',
    links: [
      { kind: 'route', label: 'New Arrivals', to: '/collections' },
      { kind: 'route', label: 'Hoodies & Sweatshirts', to: '/collections/men' },
      { kind: 'route', label: 'Oversized T-Shirts', to: '/collections/men' },
      { kind: 'route', label: 'Tailored Pants', to: '/collections' },
      { kind: 'route', label: "Women's Collection", to: '/collections/women' },
      { kind: 'anchor', label: 'Lookbook — Volume IV', href: '/#lookbook' },
    ],
  },
  {
    id: 'brand',
    title: 'The Brand',
    links: [
      { kind: 'route', label: 'About Trevori', to: '/about' },
      { kind: 'route', label: 'Our Story', to: '/about' },
      { kind: 'route', label: 'Creative Direction', to: '/about' },
      { kind: 'route', label: 'Fabric & Construction', to: '/about' },
    ],
  },
  {
    id: 'account',
    title: 'Your Account',
    links: [
      { kind: 'route', label: 'My Account', to: '/account' },
      { kind: 'route', label: 'Order Tracking', to: '/account' },
      { kind: 'route', label: 'Returns & Exchanges', to: '/account' },
      { kind: 'route', label: 'Size & Fit Guide', to: '/contact' },
    ],
  },
  {
    id: 'customer-care',
    title: 'Customer Care',
    links: [
      { kind: 'route', label: 'Contact Us', to: '/contact' },
      { kind: 'route', label: 'Customer Support', to: '/contact' },
      { kind: 'route', label: 'Concierge WhatsApp', to: '/contact' },
      { kind: 'route', label: 'Store Locator', to: '/contact' },
    ],
  },
];

const footerLinkClassName =
  'inline-block max-w-full break-words text-[13px] leading-6 text-[#706B64] transition-colors duration-200 hover:text-[#171717] hover:underline hover:decoration-[#B9AA96] hover:underline-offset-4 focus-visible:text-[#171717] focus-visible:underline focus-visible:underline-offset-4 motion-reduce:transition-none';

const legalItems = ['Privacy Policy', 'Terms of Service', 'Supply Chain Ethics'];

export const Footer: React.FC = () => {
  return (
    <footer className="w-full border-t border-[#171717]/10 bg-[#F4F1EA] text-[#171717] font-sans">
      <div className="mx-auto max-w-7xl px-5 pb-28 pt-16 sm:px-8 sm:pb-8 sm:pt-20 lg:px-12">
        <section
          aria-label="Trevori brand"
          className="grid gap-6 border-b border-[#171717]/10 pb-10 sm:gap-8 sm:pb-12 md:grid-cols-2 md:items-end md:gap-12"
        >
          <Link to="/" aria-label="Trevori homepage" className="inline-block w-fit max-w-full">
            <span className="block font-serif text-[clamp(2.8rem,8vw,5rem)] leading-none font-normal tracking-[0.18em] text-[#171717]">
              TREVORI
            </span>
          </Link>
          <div className="max-w-xl space-y-3 text-sm leading-relaxed text-[#706B64] md:ml-auto">
            <p>
              Contemporary streetwear. Refined essentials. A different perspective on everyday dressing.
            </p>
            <p>
              Rooted in architectural form, considered proportions and tactile fabric construction.
            </p>
            <div className="flex flex-wrap gap-x-5 gap-y-2 pt-2 text-xs">
              <span className="text-[#171717]">Customer Care</span>
              <a href="mailto:trevorishopping@gmail.com" className={footerLinkClassName}>
                trevorishopping@gmail.com
              </a>
              <Link to="/contact" className={footerLinkClassName}>
                Contact Us &rarr;
              </Link>
            </div>
          </div>
        </section>

        <section
          aria-labelledby="trevori-standard-title"
          className="border-b border-[#171717]/10 py-10 sm:py-12"
        >
          <h2
            id="trevori-standard-title"
            className="mb-7 text-[10px] font-medium uppercase tracking-[0.24em] text-[#706B64]"
          >
            THE TREVORI STANDARD
          </h2>
          <div className="grid grid-cols-1 gap-x-8 gap-y-8 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-[#171717]/10 lg:gap-0">
            {standardPillars.map((pillar, index) => (
              <article
                key={pillar.name}
                className={`min-w-0 ${index > 0 ? 'lg:pl-6' : ''} ${index < standardPillars.length - 1 ? 'lg:pr-6' : ''}`}
              >
                <h3 className="text-[10px] font-medium uppercase tracking-[0.18em] text-[#706B64]">
                  {pillar.name}
                </h3>
                <p className="mt-3 font-serif text-xl leading-snug text-[#171717] sm:text-[22px]">
                  {pillar.title}
                </p>
                <p className="mt-2 text-xs leading-relaxed text-[#706B64]">
                  {pillar.description}
                </p>
              </article>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="trevori-note-title"
          className="grid gap-3 border-b border-[#171717]/10 py-9 sm:grid-cols-2 sm:items-center sm:gap-8 sm:py-10"
        >
          <h2 id="trevori-note-title" className="font-serif text-2xl leading-tight text-[#171717]">
            A NOTE FROM TREVORI
          </h2>
          <p className="max-w-lg text-sm leading-relaxed text-[#706B64] sm:justify-self-end">
            Discover what&apos;s new, what&apos;s next, and everything worth wearing.
          </p>
        </section>

        <nav aria-label="Footer navigation" className="py-10 sm:py-12">
          <div className="grid grid-cols-1 gap-x-8 gap-y-9 sm:grid-cols-2 lg:grid-cols-4 lg:gap-x-10">
            {navigationGroups.map((group) => (
              <section key={group.title} aria-labelledby={`footer-${group.id}`}>
                <h2
                  id={`footer-${group.id}`}
                  className="mb-3 text-[10px] font-medium uppercase tracking-[0.22em] text-[#706B64]"
                >
                  {group.title}
                </h2>
                <ul className="space-y-1">
                  {group.links.map((link) => (
                    <li key={link.label}>
                      {link.kind === 'route' ? (
                        <Link to={link.to} className={footerLinkClassName}>
                          {link.label}
                        </Link>
                      ) : (
                        <a href={link.href} className={footerLinkClassName}>
                          {link.label}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </nav>

        <div className="flex flex-col gap-4 border-t border-[#171717]/10 pt-5 text-xs text-[#706B64] sm:flex-row sm:items-center sm:justify-between">
          <p className="leading-relaxed">
            &copy; {new Date().getFullYear()} TREVORI. ALL RIGHTS RESERVED.
          </p>
          <ul aria-label="Legal information" className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <li>
              <Link to="/contact" className={footerLinkClassName}>
                Contact Us
              </Link>
            </li>
            {legalItems.map((item) => (
              <li key={item} className="inline-flex min-w-0 items-center gap-3">
                <span aria-hidden="true" className="text-[#B9AA96]">&bull;</span>
                <span className="break-words">{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </footer>
  );
};
