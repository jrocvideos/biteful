import { useLocation } from 'react-router-dom';
import { Seo, SITE_URL } from './Seo';

interface PageSeo {
  title: string;
  description: string;
  noIndex?: boolean;
  structuredData?: Record<string, unknown>;
}

const organizationAndWebsite = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'Organization',
      '@id': `${SITE_URL}/#organization`,
      name: 'Boufet',
      url: `${SITE_URL}/`,
      description: 'Local food delivery from Vancouver restaurants.',
      areaServed: { '@type': 'City', name: 'Vancouver' },
    },
    {
      '@type': 'WebSite',
      '@id': `${SITE_URL}/#website`,
      name: 'Boufet',
      url: `${SITE_URL}/`,
      inLanguage: 'en-CA',
      publisher: { '@id': `${SITE_URL}/#organization` },
    },
  ],
};

const publicPages: Record<string, PageSeo> = {
  '/': {
    title: 'Vancouver Food Delivery from Local Restaurants | Boufet',
    description: 'Order food delivery from local Vancouver restaurants with Boufet. Enter your postal code to find restaurants delivering near you.',
    structuredData: organizationAndWebsite,
  },
  '/restaurants': {
    title: 'Local Restaurants & Food Delivery in Vancouver | Boufet',
    description: 'Find local restaurants that deliver to your Vancouver postal code. Browse available menus and delivery options with Boufet.',
  },
  '/vancouver-food-delivery': {
    title: 'Vancouver Food Delivery: Local Restaurants Near You | Boufet',
    description: 'Find food delivery in Olympic Village, Yaletown and other covered Vancouver neighbourhoods. Check your postal code for local restaurants.',
    structuredData: {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'WebPage',
          '@id': `${SITE_URL}/vancouver-food-delivery#webpage`,
          url: `${SITE_URL}/vancouver-food-delivery`,
          name: 'Vancouver Food Delivery: Local Restaurants Near You | Boufet',
          description: 'A guide to finding local restaurant delivery in covered Vancouver neighbourhoods with Boufet.',
          inLanguage: 'en-CA',
          isPartOf: { '@id': `${SITE_URL}/#website` },
          about: { '@type': 'City', name: 'Vancouver' },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: 'Vancouver Food Delivery', item: `${SITE_URL}/vancouver-food-delivery` },
          ],
        },
      ],
    },
  },
  '/business': {
    title: 'Corporate Food Delivery in Vancouver | Boufet for Business',
    description: 'Explore team and office food ordering from local Vancouver restaurants with Boufet for Business.',
  },
  '/partner': {
    title: 'Partner with Boufet: Restaurant Delivery in Vancouver | Boufet',
    description: 'List your Vancouver restaurant on Boufet. 20% commission, first 30 days commission-free, and live in about 48 hours. Apply online.',
  },
  '/driver/signup': {
    title: 'Food Delivery Driver Opportunities in Vancouver | Boufet',
    description: 'Learn about driving with Boufet and apply for local food delivery opportunities in Vancouver.',
  },
};

const privatePages: Record<string, PageSeo> = {
  '/checkout': { title: 'Checkout | Boufet', description: 'Review your Boufet order.', noIndex: true },
  '/orders': { title: 'Your Orders | Boufet', description: 'View your Boufet orders.', noIndex: true },
  '/shop': { title: 'Shop + Deliver Managed Test | Boufet', description: 'Private managed-test shopping catalog and substitution preferences.', noIndex: true },
  '/driver/shopping': { title: 'Driver Shopping Workspace | Boufet', description: 'Private managed-test driver shopping workspace.', noIndex: true },
  '/restaurant-signup': { title: 'Partner with Boufet | Boufet', description: 'Apply to list your restaurant on Boufet.', noIndex: true },
  '/login': { title: 'Sign In | Boufet', description: 'Sign in to your Boufet account.', noIndex: true },
  '/signup': { title: 'Create an Account | Boufet', description: 'Create a Boufet customer account.', noIndex: true },
  '/driver': { title: 'Driver Dashboard | Boufet', description: 'Boufet driver dashboard.', noIndex: true },
  '/driver-download': { title: 'Driver App Download | Boufet', description: 'Boufet driver app download information.', noIndex: true },
  '/kds-download': { title: 'Restaurant KDS Download | Boufet', description: 'Boufet restaurant KDS download information.', noIndex: true },
  '/restaurant-dashboard': { title: 'Restaurant Dashboard | Boufet', description: 'Boufet restaurant dashboard.', noIndex: true },
  '/kds': { title: 'Restaurant KDS | Boufet', description: 'Boufet restaurant kitchen display system.', noIndex: true },
  '/biz': { title: 'Business Dashboard | Boufet', description: 'Boufet internal business dashboard.', noIndex: true },
  '/cgo': { title: 'CGO Dashboard | Boufet', description: 'Boufet internal CGO dashboard.', noIndex: true },
  '/cto': { title: 'CTO Dashboard | Boufet', description: 'Boufet internal CTO dashboard.', noIndex: true },
};

export function SeoManager() {
  const { pathname } = useLocation();

  // Restaurant detail pages supply their own metadata after the restaurant loads.
  if (pathname.startsWith('/restaurant/')) return null;

  const normalizedPath = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
  const isPrivateDynamicPage = normalizedPath.startsWith('/order/')
    || normalizedPath.startsWith('/r/')
    || normalizedPath.startsWith('/kds/')
    || normalizedPath.startsWith('/shop/orders/')
    || normalizedPath.startsWith('/driver/shopping/');
  const page = publicPages[normalizedPath] || privatePages[normalizedPath];

  if (isPrivateDynamicPage) {
    const isOrderPage = normalizedPath.startsWith('/order/');
    const isShopOrder = normalizedPath.startsWith('/shop/orders/');
    const isDriverShopping = normalizedPath.startsWith('/driver/shopping/');
    const title = isShopOrder ? 'Shopping Order | Boufet' : isDriverShopping ? 'Driver Shopping Order | Boufet' : isOrderPage ? 'Order Details | Boufet' : 'Restaurant KDS | Boufet';
    const description = isShopOrder ? 'Private Boufet shopping order and replacement decisions.' : isDriverShopping ? 'Private managed-test driver shopping order.' : isOrderPage ? 'Boufet order details.' : 'Boufet restaurant kitchen display system.';
    return <Seo title={title} description={description} path={normalizedPath} noIndex />;
  }

  if (!page) {
    return <Seo title="Page Not Found | Boufet" description="The requested Boufet page could not be found." path={normalizedPath} noIndex />;
  }

  return <Seo {...page} path={normalizedPath} />;
}
