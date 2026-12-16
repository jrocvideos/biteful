import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, Check, ChefHat, Globe, Smartphone } from 'lucide-react';

const restaurants = [
  { name: 'Burger Vault', slug: 'burger-vault' },
  { name: 'Papa Johns', slug: 'papa-johns' },
  { name: 'Smoke2Snack', slug: 'smoke2snack' },
  { name: 'Blue Water Cafe', slug: 'blue-water-cafe' },
  { name: 'Sakura Sushi', slug: 'sakura-sushi' },
  { name: 'Cuba Street Food', slug: 'cuba-street-food' },
];

const rolloutSteps = [
  'Verify the restaurant account and its authorized kitchen access.',
  'Install the reviewed, production-signed package on the restaurant tablet.',
  'Select the authorized restaurant and verify live order flow before service.',
];

export const KDSDownload = () => {
  return (
    <div className="min-h-screen bg-[#f8f8f8]">
      <main className="mx-auto max-w-6xl px-5 pb-20 pt-28 sm:px-8 sm:pt-32">
        <section className="grid items-center gap-10 pb-16 lg:grid-cols-[1.05fr_0.95fr] lg:gap-20 lg:pb-24">
          <div>
            <img
              src="/boufet-kds-icon.svg"
              alt="Boufet KDS app icon"
              className="mb-8 h-20 w-20 rounded-[1.4rem] shadow-soft sm:h-24 sm:w-24"
            />
            <p className="mb-4 text-xs font-bold uppercase tracking-[0.22em] text-orange-600">Boufet for restaurants</p>
            <h1 className="max-w-xl text-4xl font-bold leading-[1.05] tracking-[-0.04em] text-neutral-900 sm:text-5xl lg:text-6xl">
              A dedicated kitchen screen for every restaurant.
            </h1>
            <p className="mt-6 max-w-xl text-base leading-7 text-neutral-600 sm:text-lg">
              Boufet KDS now has its own native Android variant and restaurant-selection launcher. Production rollout remains gated while kitchen authentication and live order authorization are completed.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link
                to="/kds"
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-orange-500 px-6 py-3 text-sm font-bold text-slate-950 transition-colors hover:bg-orange-400 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:ring-offset-2"
              >
                Open KDS test workspace
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <a
                href="#browser-access"
                className="inline-flex min-h-12 items-center justify-center rounded-lg border border-neutral-300 bg-white px-6 py-3 text-sm font-bold text-neutral-800 transition-colors hover:bg-neutral-50 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:ring-offset-2"
              >
                Browser access
              </a>
            </div>
          </div>

          <div className="rounded-lg bg-white p-6 shadow-soft sm:p-8">
            <div className="flex items-center justify-between gap-4 border-b border-neutral-200 pb-5">
              <h2 className="text-xl font-bold tracking-tight text-neutral-900">Platform availability</h2>
              <span className="text-xs font-semibold text-neutral-500">Version 1.0</span>
            </div>
            <dl>
              <div className="border-b border-neutral-200 py-5">
                <div className="flex items-start justify-between gap-4">
                  <dt className="font-bold text-neutral-900">Android</dt>
                  <dd className="text-right text-xs font-semibold text-orange-600">Managed testing</dd>
                </div>
                <dd className="mt-1 text-sm text-neutral-500">Native restaurant KDS variant</dd>
              </div>
              <div className="border-b border-neutral-200 py-5">
                <div className="flex items-start justify-between gap-4">
                  <dt className="font-bold text-neutral-900">Tablet or laptop</dt>
                  <dd className="text-right text-xs font-semibold text-orange-600">Browser access</dd>
                </div>
                <dd className="mt-1 text-sm text-neutral-500">Restaurant-specific web workspace</dd>
              </div>
              <div className="pt-5">
                <div className="flex items-start justify-between gap-4">
                  <dt className="font-bold text-neutral-900">Installation identity</dt>
                  <dd className="text-right text-xs font-semibold text-neutral-700">Separate from driver app</dd>
                </div>
                <dd className="mt-1 break-all text-sm text-neutral-500">com.biteful.kds</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="grid gap-6 border-t border-neutral-200 pt-14 lg:grid-cols-2">
          <article className="rounded-lg bg-white p-6 shadow-soft sm:p-8">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <Smartphone className="h-6 w-6 text-orange-600" aria-hidden="true" />
                <h2 className="text-2xl font-bold tracking-tight text-neutral-900">Android tablet</h2>
              </div>
              <span className="rounded-full bg-amber-50 px-3 py-1 text-xs font-bold text-amber-800">Test build</span>
            </div>
            <p className="mt-5 text-sm leading-6 text-neutral-600">
              The native app opens at restaurant selection and uses <span className="font-semibold text-neutral-900">com.biteful.kds</span>, so it can be installed alongside Boufet Driver without replacing it.
            </p>

            <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-5 border-y border-neutral-200 py-5 text-sm">
              <div>
                <dt className="text-xs text-neutral-500">Version</dt>
                <dd className="mt-1 font-semibold text-neutral-900">1.0 (build 1)</dd>
              </div>
              <div>
                <dt className="text-xs text-neutral-500">Requires</dt>
                <dd className="mt-1 font-semibold text-neutral-900">Android 7.0+</dd>
              </div>
              <div>
                <dt className="text-xs text-neutral-500">Distribution</dt>
                <dd className="mt-1 font-semibold text-neutral-900">Boufet-managed testing</dd>
              </div>
              <div>
                <dt className="text-xs text-neutral-500">Public APK</dt>
                <dd className="mt-1 font-semibold text-neutral-900">Not yet available</dd>
              </div>
            </dl>

            <ol className="mt-6 space-y-4">
              {rolloutSteps.map((step, index) => (
                <li key={step} className="flex items-start gap-3 text-sm leading-6 text-neutral-600">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange-50 text-xs font-bold text-orange-700">
                    {index + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>

            <p className="mt-7 flex items-start gap-2 rounded-lg bg-amber-50 p-4 text-xs leading-5 text-amber-900">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              No public APK is offered yet. Production signing, physical-tablet testing, restaurant authentication, and server-side order authorization are still required.
            </p>
          </article>

          <article id="browser-access" className="scroll-mt-24 rounded-lg bg-white p-6 shadow-soft sm:p-8">
            <div className="flex items-center gap-3">
              <Globe className="h-6 w-6 text-orange-600" aria-hidden="true" />
              <h2 className="text-2xl font-bold tracking-tight text-neutral-900">Browser workspace</h2>
            </div>
            <p className="mt-5 text-sm leading-6 text-neutral-600">
              Open a restaurant-specific test workspace on an iPad, Android tablet, laptop, or desktop browser.
            </p>

            <div className="mt-6 divide-y divide-neutral-200 border-y border-neutral-200">
              {restaurants.map((restaurant) => (
                <Link
                  key={restaurant.slug}
                  to={`/r/${restaurant.slug}/orders`}
                  className="group flex min-h-14 items-center justify-between gap-4 py-3 focus:outline-none focus:ring-2 focus:ring-orange-500"
                >
                  <span className="flex items-center gap-3 text-sm font-semibold text-neutral-800">
                    <ChefHat className="h-4 w-4 text-neutral-400 transition-colors group-hover:text-orange-600" aria-hidden="true" />
                    {restaurant.name}
                  </span>
                  <ArrowRight className="h-4 w-4 text-orange-600 transition-transform group-hover:translate-x-1" aria-hidden="true" />
                </Link>
              ))}
            </div>

            <p className="mt-5 text-xs leading-5 text-neutral-500">
              Disconnected workspaces can display demonstration orders. Do not use demonstration data to prepare or fulfill real customer orders.
            </p>
          </article>
        </section>

        <section className="mt-14 border-t border-neutral-200 pt-10">
          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <h2 className="text-lg font-bold text-neutral-900">Before restaurant rollout</h2>
              <ul className="mt-4 space-y-3 text-sm leading-6 text-neutral-600">
                <li className="flex items-start gap-2">
                  <Check className="mt-1 h-4 w-4 shrink-0 text-orange-600" aria-hidden="true" />
                  Confirm the signed app identity and restaurant account before installation.
                </li>
                <li className="flex items-start gap-2">
                  <Check className="mt-1 h-4 w-4 shrink-0 text-orange-600" aria-hidden="true" />
                  Verify incoming orders and every status action on the actual restaurant tablet.
                </li>
              </ul>
            </div>
            <div className="md:text-right">
              <h2 className="text-lg font-bold text-neutral-900">Looking for the driver app?</h2>
              <p className="mt-3 text-sm leading-6 text-neutral-600">Driver and restaurant installations remain separate.</p>
              <Link to="/driver-download" className="mt-4 inline-flex items-center gap-2 text-sm font-bold text-orange-600 hover:text-orange-800">
                View driver app options
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
