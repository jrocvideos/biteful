import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, MapPin, Search, Store } from 'lucide-react';

const faqs = [
  {
    question: 'Where does Boufet deliver in Vancouver?',
    answer: 'Boufet currently highlights service in Olympic Village and Yaletown. Restaurant availability depends on your exact postal code, each restaurant’s location and current delivery coverage, so checking your postal code is the most accurate way to see your options.',
  },
  {
    question: 'How do I find restaurants that deliver near me?',
    answer: 'Enter your Canadian postal code in the location field. Boufet verifies the location and shows restaurants within the applicable delivery radius instead of displaying a generic list of Vancouver restaurants.',
  },
  {
    question: 'Why is a restaurant I know not shown for my address?',
    answer: 'The restaurant may be outside the delivery radius for your verified location, may not currently be open, or may not be available on Boufet. A missing restaurant does not mean it is closed permanently.',
  },
  {
    question: 'Does every Vancouver postal code have delivery coverage?',
    answer: 'No. Coverage can vary by neighbourhood and restaurant. If no restaurants are available for your postal code, Boufet will tell you rather than showing unrelated results.',
  },
];

export function VancouverFoodDeliveryPage() {
  return (
    <main className="pt-28 pb-20">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 lg:px-8">
        <nav aria-label="Breadcrumb" className="mb-8 text-sm text-muted-foreground">
          <ol className="flex flex-wrap items-center gap-2">
            <li><Link to="/" className="hover:text-foreground">Home</Link></li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-foreground">Vancouver Food Delivery</li>
          </ol>
        </nav>

        <header className="mb-12">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full bg-primary/10 px-4 py-2 text-sm font-medium text-primary">
            <MapPin className="h-4 w-4" />
            Local delivery in Vancouver, British Columbia
          </div>
          <h1 className="mb-6 text-4xl font-bold tracking-tight sm:text-5xl">Vancouver food delivery from local restaurants</h1>
          <p className="text-lg leading-8 text-muted-foreground">
            Find restaurants that deliver to your Vancouver neighbourhood with Boufet. Enter your postal code to check real coverage and see relevant local options—not an unrelated city-wide list.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/restaurants" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-6 py-3 font-semibold text-primary-foreground hover:bg-primary/90">
              Find restaurants near you <ArrowRight className="h-4 w-4" />
            </Link>
            <Link to="/business" className="inline-flex min-h-12 items-center justify-center rounded-xl border border-border bg-card px-6 py-3 font-semibold hover:bg-muted">
              Boufet for Business
            </Link>
          </div>
        </header>

        <section aria-labelledby="coverage-heading" className="mb-14">
          <h2 id="coverage-heading" className="mb-4 text-2xl font-bold">Food delivery in Vancouver neighbourhoods</h2>
          <p className="mb-6 leading-7 text-muted-foreground">
            Boufet’s current Vancouver coverage highlights Olympic Village and Yaletown. Exact availability still depends on the delivery address, restaurant distance and whether the restaurant is open.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <article className="rounded-2xl border border-border bg-card p-6">
              <h3 className="mb-2 text-xl font-semibold">Olympic Village food delivery</h3>
              <p className="leading-7 text-muted-foreground">Check your postal code for restaurants within reach of Olympic Village and nearby addresses. You will see only options that match the current location-based search.</p>
            </article>
            <article className="rounded-2xl border border-border bg-card p-6">
              <h3 className="mb-2 text-xl font-semibold">Yaletown food delivery</h3>
              <p className="leading-7 text-muted-foreground">Looking for dinner, lunch or a snack in Yaletown? Verify your postal code to discover which available restaurants currently deliver to your location.</p>
            </article>
          </div>
        </section>

        <section aria-labelledby="how-it-works-heading" className="mb-14">
          <h2 id="how-it-works-heading" className="mb-6 text-2xl font-bold">How Boufet finds food near you</h2>
          <div className="space-y-4">
            <article className="flex gap-4 rounded-2xl border border-border p-5">
              <Search className="mt-1 h-6 w-6 flex-shrink-0 text-primary" />
              <div><h3 className="font-semibold">1. Enter your postal code</h3><p className="mt-1 leading-7 text-muted-foreground">Your Canadian postal code gives Boufet a specific location to verify. The code is used for location search rather than added to newly generated restaurant-page URLs.</p></div>
            </article>
            <article className="flex gap-4 rounded-2xl border border-border p-5">
              <MapPin className="mt-1 h-6 w-6 flex-shrink-0 text-primary" />
              <div><h3 className="font-semibold">2. Check restaurants within the delivery radius</h3><p className="mt-1 leading-7 text-muted-foreground">Boufet compares verified restaurant coordinates with your location. This helps keep unrelated restaurants outside the applicable radius out of your results.</p></div>
            </article>
            <article className="flex gap-4 rounded-2xl border border-border p-5">
              <Store className="mt-1 h-6 w-6 flex-shrink-0 text-primary" />
              <div><h3 className="font-semibold">3. Browse available menus</h3><p className="mt-1 leading-7 text-muted-foreground">Open a restaurant to review its current menu and ordering information. If your location has no coverage, you will receive an honest no-coverage message.</p></div>
            </article>
          </div>
        </section>

        <section aria-labelledby="local-heading" className="mb-14 rounded-2xl bg-muted/40 p-6 sm:p-8">
          <h2 id="local-heading" className="mb-4 text-2xl font-bold">A more local way to order</h2>
          <p className="mb-5 leading-7 text-muted-foreground">Boufet is built around local restaurant discovery and clear delivery availability. Location-based results make it easier to understand which options are actually relevant before you choose a menu.</p>
          <ul className="space-y-3">
            {['Postal-code-specific restaurant discovery', 'Distance checks using restaurant coordinates', 'Clear loading, error and no-coverage states', 'Separate customer, restaurant and driver experiences'].map(item => (
              <li key={item} className="flex items-start gap-3"><CheckCircle2 className="mt-1 h-5 w-5 flex-shrink-0 text-primary" /><span>{item}</span></li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="faq-heading">
          <h2 id="faq-heading" className="mb-6 text-2xl font-bold">Vancouver food delivery FAQs</h2>
          <div className="space-y-4">
            {faqs.map(({ question, answer }) => (
              <details key={question} className="rounded-xl border border-border bg-card p-5">
                <summary className="cursor-pointer font-semibold">{question}</summary>
                <p className="mt-3 leading-7 text-muted-foreground">{answer}</p>
              </details>
            ))}
          </div>
        </section>

        <div className="mt-12 rounded-2xl border border-primary/20 bg-primary/5 p-6 text-center sm:p-8">
          <h2 className="mb-3 text-2xl font-bold">See what delivers to your neighbourhood</h2>
          <p className="mx-auto mb-6 max-w-2xl leading-7 text-muted-foreground">Start with your postal code for the most accurate restaurant availability.</p>
          <Link to="/restaurants" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-6 py-3 font-semibold text-primary-foreground hover:bg-primary/90">
            Browse local restaurants <ArrowRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </main>
  );
}
