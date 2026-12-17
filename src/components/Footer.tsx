import { Link } from 'react-router-dom';

export const Footer = () => {
  return (
    <footer className="bg-card border-t pt-16 pb-8">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-2 md:grid-cols-3 gap-8 mb-12">
          <div className="col-span-2 md:col-span-1">
            <div className="flex items-center gap-2 mb-4">
              <div className="w-8 h-8 rounded-lg bg-teal-600 flex items-center justify-center"><span className="text-white font-bold">B</span></div>
              <span className="font-bold text-xl">Boufet</span>
            </div>
            <p className="text-muted-foreground text-sm">Your favorite food, delivered fast. Quality restaurants, quick delivery, zero hassle.</p>
          </div>
          <div>
            <h4 className="font-bold mb-4">Explore</h4>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li><Link to="/restaurants" className="hover:text-foreground transition-colors">Restaurants</Link></li>
              <li><Link to="/shop" className="hover:text-foreground transition-colors">Shop + Deliver</Link></li>
              <li><Link to="/vancouver-food-delivery" className="hover:text-foreground transition-colors">Vancouver Food Delivery</Link></li>
              <li><Link to="/login" className="hover:text-foreground transition-colors">Sign In</Link></li>
              <li><Link to="/signup" className="hover:text-foreground transition-colors">Create Account</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="font-bold mb-4">Partners</h4>
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li><Link to="/partner" className="hover:text-foreground transition-colors">For Restaurants</Link></li>
              <li><Link to="/business" className="hover:text-foreground transition-colors">For Business</Link></li>
              <li><Link to="/driver/signup" className="hover:text-foreground transition-colors">For Drivers</Link></li>
              <li><Link to="/driver-download" className="hover:text-foreground transition-colors">Driver App</Link></li>
              <li><Link to="/kds-download" className="hover:text-foreground transition-colors">Restaurant KDS</Link></li>
            </ul>
          </div>
        </div>
        <div className="pt-8 border-t flex flex-col md:flex-row justify-between items-center gap-4 text-sm text-muted-foreground">
          <p>&copy; {new Date().getFullYear()} Boufet. All rights reserved.</p>
          <p>Local restaurants. Location-based delivery.</p>
        </div>
      </div>
    </footer>
  );
};
