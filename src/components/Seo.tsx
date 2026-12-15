import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

export const SITE_URL = 'https://boufet.com';
export const DEFAULT_SOCIAL_IMAGE = 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1200&h=630&q=80';

type StructuredData = Record<string, unknown> | Record<string, unknown>[];

interface SeoProps {
  title: string;
  description: string;
  path?: string;
  image?: string;
  imageAlt?: string;
  type?: 'website' | 'article' | 'restaurant';
  noIndex?: boolean;
  structuredData?: StructuredData;
}

export function absoluteUrl(path: string) {
  if (/^https?:\/\//.test(path)) return path;
  return `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;
}

function setMeta(attribute: 'name' | 'property', key: string, content: string) {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.content = content;
}

function setCanonical(url: string) {
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'canonical';
    document.head.appendChild(link);
  }
  link.href = url;
}

export function Seo({
  title,
  description,
  path,
  image = DEFAULT_SOCIAL_IMAGE,
  imageAlt = 'Local restaurant food available for delivery with Boufet',
  type = 'website',
  noIndex = false,
  structuredData,
}: SeoProps) {
  const location = useLocation();
  const requestedPath = path ?? location.pathname;
  const canonicalPath = requestedPath === '/' ? '/' : `/${requestedPath.replace(/^\/+|\/+$/g, '')}`;
  const canonicalUrl = absoluteUrl(canonicalPath);
  const socialImage = absoluteUrl(image);
  const serializedData = structuredData ? JSON.stringify(structuredData) : '';

  useEffect(() => {
    document.title = title;
    setMeta('name', 'description', description);
    setMeta('name', 'robots', noIndex ? 'noindex, follow' : 'index, follow, max-image-preview:large');
    setCanonical(canonicalUrl);

    setMeta('property', 'og:site_name', 'Boufet');
    setMeta('property', 'og:locale', 'en_CA');
    setMeta('property', 'og:type', type);
    setMeta('property', 'og:title', title);
    setMeta('property', 'og:description', description);
    setMeta('property', 'og:url', canonicalUrl);
    setMeta('property', 'og:image', socialImage);
    setMeta('property', 'og:image:width', '1200');
    setMeta('property', 'og:image:height', '630');
    setMeta('property', 'og:image:alt', imageAlt);
    setMeta('name', 'twitter:card', 'summary_large_image');
    setMeta('name', 'twitter:title', title);
    setMeta('name', 'twitter:description', description);
    setMeta('name', 'twitter:image', socialImage);
    setMeta('name', 'twitter:image:alt', imageAlt);

    const scriptId = 'boufet-structured-data';
    let script = document.getElementById(scriptId) as HTMLScriptElement | null;
    if (!serializedData) {
      script?.remove();
      return;
    }
    if (!script) {
      script = document.createElement('script');
      script.id = scriptId;
      script.type = 'application/ld+json';
      document.head.appendChild(script);
    }
    script.textContent = serializedData;
  }, [title, description, canonicalUrl, socialImage, imageAlt, type, noIndex, serializedData]);

  return null;
}
