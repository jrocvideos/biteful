import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, ChefHat } from 'lucide-react';

const restaurants = [
  { name: 'Burger Vault', slug: 'burger-vault' },
  { name: 'Papa Johns', slug: 'papa-johns' },
  { name: 'Smoke2Snack', slug: 'smoke2snack' },
  { name: 'Blue Water Cafe', slug: 'blue-water-cafe' },
  { name: 'Sakura Sushi', slug: 'sakura-sushi' },
  { name: 'Cuba Street Food', slug: 'cuba-street-food' },
];

export const KdsLauncher = () => {
  return (
    <main className="min-h-screen bg-slate-950 px-5 py-10 text-white sm:px-8 sm:py-14">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-center gap-4 border-b border-slate-800 pb-8">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-orange-500 text-2xl font-black text-slate-950">
            K
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-orange-400">Boufet KDS</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight sm:text-3xl">Select a test kitchen</h1>
          </div>
        </div>

        <div className="mt-7 flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm leading-6 text-amber-100">
          <AlertCircle className="mt-1 h-5 w-5 shrink-0 text-amber-400" aria-hidden="true" />
          <p>
            Managed testing only. Workspaces can contain demonstration orders and must not be used to accept, prepare, or fulfill real customer orders.
          </p>
        </div>

        <div className="mt-8 divide-y divide-slate-800 border-y border-slate-800">
          {restaurants.map((restaurant) => (
            <Link
              key={restaurant.slug}
              to={`/kds/${restaurant.slug}`}
              className="group flex min-h-16 items-center justify-between gap-4 py-4 focus:outline-none focus:ring-2 focus:ring-orange-400"
            >
              <span className="flex items-center gap-3 font-semibold text-slate-100">
                <ChefHat className="h-5 w-5 text-slate-500 transition-colors group-hover:text-orange-400" aria-hidden="true" />
                {restaurant.name}
              </span>
              <span className="flex items-center gap-2 text-sm font-semibold text-orange-400">
                Open test workspace
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" aria-hidden="true" />
              </span>
            </Link>
          ))}
        </div>

        <div className="mt-8 flex flex-col gap-3 text-sm text-slate-400 sm:flex-row sm:items-center sm:justify-between">
          <p>Native Android variant: version 1.0 (build 1)</p>
          <Link to="/kds-download" className="font-semibold text-orange-400 hover:text-orange-300">
            Distribution and browser setup
          </Link>
        </div>
      </div>
    </main>
  );
};
