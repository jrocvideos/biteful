import { useState, useCallback, useEffect } from 'react';
import { CartItem, MenuItem } from '../types';

// An item can only be ordered if it has a real price and comes from a real restaurant.
// (Old "recommendation" cards used to put made-up items like "rec-0" from restaurant "1" in carts.)
const FAKE_RESTAURANTS = new Set(['', '1', '2', 'addon']);
export const isOrderable = (i: Partial<CartItem>) =>
  Number.isFinite(Number(i.price)) && Number(i.price) > 0 && !!i.id && !String(i.id).startsWith('rec-')
  && !FAKE_RESTAURANTS.has(String(i.restaurantId ?? '')) && Number.isFinite(Number(i.quantity)) && Number(i.quantity) > 0;

export const useCart = () => {
  const [items, setItems] = useState<CartItem[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = JSON.parse(localStorage.getItem('biteful-cart') || '[]');
        return Array.isArray(saved) ? saved.filter(isOrderable) : [];
      } catch { return []; }
    }
    return [];
  });
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    localStorage.setItem('biteful-cart', JSON.stringify(items));
  }, [items]);

  const addToCart = useCallback((menuItem: MenuItem, restaurantId: string, restaurantName: string) => {
    if (!isOrderable({ ...menuItem, restaurantId, quantity: 1 })) return;
    // One restaurant per order, like every delivery app: offer to start a new cart.
    const other = items.find(i => i.restaurantId !== restaurantId);
    if (other) {
      const ok = window.confirm(`Your cart has items from ${other.restaurantName || 'another restaurant'}. Start a new cart from ${restaurantName}?`);
      if (!ok) return;
      setItems([{ ...menuItem, quantity: 1, restaurantId, restaurantName }]);
      return;
    }
    setItems(current => {
      const existing = current.find(i => i.id === menuItem.id && i.restaurantId === restaurantId);
      if (existing) {
        return current.map(i =>
          i.id === menuItem.id && i.restaurantId === restaurantId
            ? { ...i, quantity: i.quantity + 1 }
            : i
        );
      }
      return [...current, { ...menuItem, quantity: 1, restaurantId, restaurantName }];
    });
  }, [items]);

  const removeFromCart = useCallback((menuItemId: string, restaurantId: string) => {
    setItems(current => current.filter(i => !(i.id === menuItemId && i.restaurantId === restaurantId)));
  }, []);

  const updateQuantity = useCallback((menuItemId: string, restaurantId: string, quantity: number) => {
    if (quantity < 1) {
      removeFromCart(menuItemId, restaurantId);
      return;
    }
    setItems(current => 
      current.map(i => 
        i.id === menuItemId && i.restaurantId === restaurantId
          ? { ...i, quantity }
          : i
      )
    );
  }, [removeFromCart]);

  const clearCart = useCallback(() => setItems([]), []);
  
  const total = Math.round(items.reduce((sum, item) => sum + (isOrderable(item) ? Number(item.price) * Number(item.quantity) : 0), 0) * 100) / 100;
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  return {
    items, isOpen, setIsOpen, addToCart, removeFromCart,
    updateQuantity, clearCart, total, itemCount
  };
};
