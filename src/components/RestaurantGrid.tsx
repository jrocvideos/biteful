import { useState } from 'react';
import { RestaurantCard } from './RestaurantCard';
import { CategoryPill } from './CategoryPill';
import { categories } from '../data/restaurants';
import { MenuItem } from '../types';
import { CUSTOMER_POSTAL_STORAGE_KEY, useNearbyRestaurants } from '../hooks/useNearbyRestaurants';

interface RestaurantGridProps {
  onAddToCart: (item: MenuItem, restaurantId: string, restaurantName: string) => void;
}

export const RestaurantGrid = ({ onAddToCart }: RestaurantGridProps) => {
  const [activeCategory, setActiveCategory] = useState('all');
  const [postalCode] = useState(() => {
    try { return sessionStorage.getItem(CUSTOMER_POSTAL_STORAGE_KEY) || ''; } catch { return ''; }
  });
  const { status, location, restaurants, error } = useNearbyRestaurants(postalCode);

  const filteredRestaurants = activeCategory === 'all'
    ? restaurants
    : restaurants.filter((restaurant) => restaurant.cuisine?.toLowerCase() === activeCategory);

  return (
    <section className="py-20 bg-muted/30">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="mb-12">
          <h2 className="text-3xl md:text-4xl font-bold text-foreground mb-4">Popular Near You</h2>
          <p className="text-muted-foreground">
            {location ? `Open restaurants within ${location.country === 'US' ? '10 miles' : '10 km'} of ${location.postalCode}` : 'Enter your postal or ZIP code to discover restaurants in your delivery area.'}
          </p>
        </div>

        {!postalCode && (
          <div className="bg-card border border-border rounded-2xl p-8 text-center">
            <p className="text-muted-foreground mb-4">We will not show unrelated restaurants before verifying your location.</p>
            <a href="#location-search" className="inline-flex px-5 py-2.5 bg-primary text-primary-foreground rounded-xl font-medium focus:outline-none focus:ring-2 focus:ring-primary/50">Enter your location</a>
          </div>
        )}
        {status === 'loading' && <p role="status" className="text-center py-12 text-muted-foreground">Finding restaurants near {postalCode}…</p>}
        {status === 'error' && <p role="alert" className="text-center py-12 text-muted-foreground">{error}</p>}
        {status === 'ready' && restaurants.length === 0 && (
          <p className="bg-card border border-border rounded-2xl p-8 text-center text-muted-foreground">No open restaurants currently deliver to {location?.postalCode}.</p>
        )}
        {status === 'ready' && restaurants.length > 0 && (
          <>
            <div className="flex gap-3 overflow-x-auto pb-6 mb-8 hide-scrollbar">
              {categories.map((category) => (
                <CategoryPill key={category.id} category={category} isActive={activeCategory === category.id} onClick={() => setActiveCategory(category.id)} />
              ))}
            </div>
            <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-8">
              {filteredRestaurants.map((restaurant) => (
                <RestaurantCard key={restaurant.id} restaurant={restaurant}
                  onAddToCart={(item) => onAddToCart(item, restaurant.id, restaurant.name)} />
              ))}
            </div>
            {filteredRestaurants.length === 0 && <p className="text-center py-8 text-muted-foreground">No nearby restaurants match this category.</p>}
          </>
        )}
      </div>
    </section>
  );
};
