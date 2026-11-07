/**
 * Sample CSV and JSON templates for store onboarding and catalog initialization.
 * Formatted for Indian retail / Kirana grocery stores.
 */

export const SAMPLE_INVENTORY_CSV = `barcode,name,category,unit,mrp,selling_price,cost_price,opening_stock,tax_percent
8901030383789,Surf Excel Easy Wash 1 kg,Household & Cleaning,piece,145.00,135.00,118.00,50,18
8901725181222,Aashirvaad Shudh Chakki Atta 5 kg,Atta & Flours,piece,265.00,248.00,225.00,30,0
8901262010054,Amul Taaza Toned Milk 1 L,Dairy & Bread,piece,56.00,56.00,49.00,80,0
8901499008107,Tata Salt Vacuum Evaporated 1 kg,Salt & Sugar,piece,28.00,26.00,22.00,100,0
8901058852342,Maggi 2-Minute Masala Noodles 70 g,Instant Food & Snacks,piece,14.00,14.00,11.50,120,12
8906007280014,Fortune Kachi Ghani Mustard Oil 1 L,Edible Oils & Ghee,piece,165.00,152.00,136.00,40,5
,Toor Dal Premium (Loose),Dals & Pulses,kg,175.00,160.00,142.00,65.5,0
,Madhur Pure Sugar (Loose),Salt & Sugar,kg,48.00,44.00,39.00,120.0,0
8901063012786,Britannia Good Day Butter 200 g,Biscuits & Cookies,piece,40.00,38.00,33.00,60,18
8901030705574,Dettol Original Bathing Soap 125 g,Personal Care,piece,65.00,60.00,52.00,45,18`;

export const SAMPLE_INVENTORY_JSON = `[
  {
    "barcode": "8901030383789",
    "name": "Surf Excel Easy Wash 1 kg",
    "category": "Household & Cleaning",
    "unit": "piece",
    "mrp": 145.00,
    "selling_price": 135.00,
    "cost_price": 118.00,
    "opening_stock": 50,
    "tax_percent": 18
  },
  {
    "barcode": "8901725181222",
    "name": "Aashirvaad Shudh Chakki Atta 5 kg",
    "category": "Atta & Flours",
    "unit": "piece",
    "mrp": 265.00,
    "selling_price": 248.00,
    "cost_price": 225.00,
    "opening_stock": 30,
    "tax_percent": 0
  },
  {
    "barcode": "8901262010054",
    "name": "Amul Taaza Toned Milk 1 L",
    "category": "Dairy & Bread",
    "unit": "piece",
    "mrp": 56.00,
    "selling_price": 56.00,
    "cost_price": 49.00,
    "opening_stock": 80,
    "tax_percent": 0
  },
  {
    "barcode": "",
    "name": "Toor Dal Premium (Loose)",
    "category": "Dals & Pulses",
    "unit": "kg",
    "mrp": 175.00,
    "selling_price": 160.00,
    "cost_price": 142.00,
    "opening_stock": 65.5,
    "tax_percent": 0
  }
]`;

export const SAMPLE_SUPPLIERS_CSV = `supplier_name,contact_person,phone,email,gstin,category_supplied,payment_terms_days
Arora Distributors (HUL),Ramesh Arora,9811002233,arora.dist@huldist.in,07AAAAA0000A1Z5,FMCG & Detergents,14
Dilli Dairy Milk Agency,Sunil Yadav,9818004455,dillidairy@yahoo.co.in,07BBBBB1111B1Z2,Dairy & Bread,7
Goyal Grain & Pulse Merchant,Suresh Goyal,9810112233,goyalgrains@gmail.com,07CCCCC2222C1Z8,Dals & Staples,21
Gupta Oil Traders,Deepak Gupta,9899112233,guptaoil@rediffmail.com,07DDDDD3333D1Z4,Edible Oils & Ghee,15`;

export const SAMPLE_SUPPLIERS_JSON = `[
  {
    "supplier_name": "Arora Distributors (HUL)",
    "contact_person": "Ramesh Arora",
    "phone": "9811002233",
    "email": "arora.dist@huldist.in",
    "gstin": "07AAAAA0000A1Z5",
    "category_supplied": "FMCG & Detergents",
    "payment_terms_days": 14
  },
  {
    "supplier_name": "Dilli Dairy Milk Agency",
    "contact_person": "Sunil Yadav",
    "phone": "9818004455",
    "email": "dillidairy@yahoo.co.in",
    "gstin": "07BBBBB1111B1Z2",
    "category_supplied": "Dairy & Bread",
    "payment_terms_days": 7
  },
  {
    "supplier_name": "Goyal Grain & Pulse Merchant",
    "contact_person": "Suresh Goyal",
    "phone": "9810112233",
    "email": "goyalgrains@gmail.com",
    "gstin": "07CCCCC2222C1Z8",
    "category_supplied": "Dals & Staples",
    "payment_terms_days": 21
  }
]`;

export const SAMPLE_SALES_CSV = `invoice_no,date_time,customer_phone,payment_mode,subtotal,tax,discount,total_rupees
INV-2026-001,2026-10-25 10:15:00,9876543210,cash,450.00,0.00,0.00,450.00
INV-2026-002,2026-10-25 11:30:20,9811223344,upi,820.00,12.00,20.00,812.00
INV-2026-003,2026-10-25 14:45:10,9899001122,card,1240.00,35.00,0.00,1275.00
INV-2026-004,2026-10-26 09:20:00,9818002244,cash,265.00,0.00,15.00,250.00`;

export const SAMPLE_SALES_JSON = `[
  {
    "invoice_no": "INV-2026-001",
    "date_time": "2026-10-25T10:15:00Z",
    "customer_phone": "9876543210",
    "payment_mode": "cash",
    "total_rupees": 450.00
  },
  {
    "invoice_no": "INV-2026-002",
    "date_time": "2026-10-25T11:30:20Z",
    "customer_phone": "9811223344",
    "payment_mode": "upi",
    "total_rupees": 812.00
  },
  {
    "invoice_no": "INV-2026-003",
    "date_time": "2026-10-25T14:45:10Z",
    "customer_phone": "9899001122",
    "payment_mode": "card",
    "total_rupees": 1275.00
  }
]`;

/**
 * Standard Indian Kirana Starter Catalog (50+ high-velocity essentials).
 * Enables 60-second instant store onboarding.
 */
export const KIRANA_STARTER_ITEMS = [
  // Staples & Atta
  { barcode: "8901725181222", name: "Aashirvaad Shudh Chakki Atta 5 kg", category: "Atta & Flours", unit: "piece", mrp: 265, selling_price: 248, cost_price: 225, stock: 40, tax: 0 },
  { barcode: "8901725181444", name: "Aashirvaad Shudh Chakki Atta 10 kg", category: "Atta & Flours", unit: "piece", mrp: 510, selling_price: 480, cost_price: 440, stock: 25, tax: 0 },
  { barcode: "8906007280222", name: "Fortune Chakki Fresh Atta 5 kg", category: "Atta & Flours", unit: "piece", mrp: 250, selling_price: 235, cost_price: 215, stock: 30, tax: 0 },
  { barcode: "8901499008107", name: "Tata Salt Vacuum Evaporated 1 kg", category: "Salt & Sugar", unit: "piece", mrp: 28, selling_price: 26, cost_price: 22, stock: 120, tax: 0 },
  { barcode: "8901725013349", name: "Madhur Pure & Hygienic Sugar 1 kg", category: "Salt & Sugar", unit: "piece", mrp: 55, selling_price: 52, cost_price: 46, stock: 80, tax: 0 },
  { barcode: "", name: "Madhur Pure Sugar (Loose)", category: "Salt & Sugar", unit: "kg", mrp: 48, selling_price: 44, cost_price: 39, stock: 150, tax: 0 },
  { barcode: "8901725191111", name: "India Gate Basmati Rice Feast Rozzana 5 kg", category: "Rice & Grains", unit: "piece", mrp: 495, selling_price: 440, cost_price: 390, stock: 25, tax: 0 },
  { barcode: "", name: "Kolam Steam Rice Regular (Loose)", category: "Rice & Grains", unit: "kg", mrp: 65, selling_price: 60, cost_price: 52, stock: 120, tax: 0 },
  { barcode: "", name: "Toor Dal Desi Premium (Loose)", category: "Dals & Pulses", unit: "kg", mrp: 175, selling_price: 160, cost_price: 142, stock: 85, tax: 0 },
  { barcode: "", name: "Moong Dal Dhuli (Loose)", category: "Dals & Pulses", unit: "kg", mrp: 135, selling_price: 125, cost_price: 110, stock: 60, tax: 0 },
  { barcode: "", name: "Chana Dal Premium (Loose)", category: "Dals & Pulses", unit: "kg", mrp: 105, selling_price: 95, cost_price: 82, stock: 75, tax: 0 },
  { barcode: "", name: "Rajma Chitra (Loose)", category: "Dals & Pulses", unit: "kg", mrp: 160, selling_price: 148, cost_price: 130, stock: 50, tax: 0 },

  // Dairy & Bread
  { barcode: "8901262010054", name: "Amul Taaza Toned Milk 1 L", category: "Dairy & Bread", unit: "piece", mrp: 56, selling_price: 56, cost_price: 49, stock: 90, tax: 0 },
  { barcode: "8901262010047", name: "Amul Taaza Toned Milk 500 ml", category: "Dairy & Bread", unit: "piece", mrp: 28, selling_price: 28, cost_price: 24.5, stock: 120, tax: 0 },
  { barcode: "8901262010023", name: "Amul Gold Full Cream Milk 1 L", category: "Dairy & Bread", unit: "piece", mrp: 68, selling_price: 68, cost_price: 60, stock: 75, tax: 0 },
  { barcode: "8901262010016", name: "Amul Gold Full Cream Milk 500 ml", category: "Dairy & Bread", unit: "piece", mrp: 34, selling_price: 34, cost_price: 30, stock: 100, tax: 0 },
  { barcode: "8901262012010", name: "Amul Pasteurized Butter 100 g", category: "Dairy & Bread", unit: "piece", mrp: 58, selling_price: 57, cost_price: 51, stock: 60, tax: 12 },
  { barcode: "8901262012058", name: "Amul Pasteurized Butter 500 g", category: "Dairy & Bread", unit: "piece", mrp: 275, selling_price: 270, cost_price: 245, stock: 35, tax: 12 },
  { barcode: "8901262013017", name: "Amul Masti Dahi Cup 400 g", category: "Dairy & Bread", unit: "piece", mrp: 40, selling_price: 40, cost_price: 34, stock: 50, tax: 0 },

  // Edible Oils & Ghee
  { barcode: "8906007280014", name: "Fortune Kachi Ghani Mustard Oil 1 L", category: "Edible Oils & Ghee", unit: "piece", mrp: 165, selling_price: 152, cost_price: 136, stock: 60, tax: 5 },
  { barcode: "8906007280045", name: "Fortune Sunlite Refined Sunflower Oil 1 L", category: "Edible Oils & Ghee", unit: "piece", mrp: 155, selling_price: 142, cost_price: 128, stock: 50, tax: 5 },
  { barcode: "8901030861111", name: "Saffola Gold Pro Healthy Lifestyle Oil 1 L", category: "Edible Oils & Ghee", unit: "piece", mrp: 195, selling_price: 178, cost_price: 158, stock: 40, tax: 5 },
  { barcode: "8901262011013", name: "Amul Pure Ghee Pouch 1 L", category: "Edible Oils & Ghee", unit: "piece", mrp: 610, selling_price: 585, cost_price: 535, stock: 30, tax: 12 },
  { barcode: "8901262011020", name: "Amul Pure Ghee Ceka Pack 500 ml", category: "Edible Oils & Ghee", unit: "piece", mrp: 315, selling_price: 305, cost_price: 278, stock: 35, tax: 12 },

  // Spices & Masalas
  { barcode: "8901499009104", name: "Tata Sampann Turmeric Powder 200 g", category: "Spices & Masalas", unit: "piece", mrp: 65, selling_price: 58, cost_price: 48, stock: 55, tax: 5 },
  { barcode: "8901499009203", name: "Tata Sampann Red Chilli Powder 200 g", category: "Spices & Masalas", unit: "piece", mrp: 95, selling_price: 86, cost_price: 72, stock: 50, tax: 5 },
  { barcode: "8901499009302", name: "Tata Sampann Coriander Powder 200 g", category: "Spices & Masalas", unit: "piece", mrp: 75, selling_price: 68, cost_price: 56, stock: 45, tax: 5 },
  { barcode: "8901512001017", name: "Everest Garam Masala 100 g", category: "Spices & Masalas", unit: "piece", mrp: 88, selling_price: 82, cost_price: 69, stock: 60, tax: 5 },
  { barcode: "8901242001018", name: "MDH Deggi Mirch 100 g", category: "Spices & Masalas", unit: "piece", mrp: 98, selling_price: 92, cost_price: 78, stock: 50, tax: 5 },

  // Instant Foods & Snacks
  { barcode: "8901058852342", name: "Maggi 2-Minute Masala Noodles 70 g", category: "Instant Food & Snacks", unit: "piece", mrp: 14, selling_price: 14, cost_price: 11.5, stock: 150, tax: 12 },
  { barcode: "8901058852441", name: "Maggi 2-Minute Masala Noodles 280 g (Pack of 4)", category: "Instant Food & Snacks", unit: "piece", mrp: 56, selling_price: 54, cost_price: 45, stock: 70, tax: 12 },
  { barcode: "8901719101014", name: "Parle-G Glucose Biscuits 250 g", category: "Biscuits & Cookies", unit: "piece", mrp: 25, selling_price: 24, cost_price: 20, stock: 100, tax: 18 },
  { barcode: "8901063012786", name: "Britannia Good Day Butter 200 g", category: "Biscuits & Cookies", unit: "piece", mrp: 40, selling_price: 38, cost_price: 33, stock: 75, tax: 18 },
  { barcode: "8901063013332", name: "Britannia Marie Gold 300 g", category: "Biscuits & Cookies", unit: "piece", mrp: 45, selling_price: 42, cost_price: 36, stock: 80, tax: 18 },
  { barcode: "8904063200111", name: "Haldiram's Nagpur Aloo Bhujia 400 g", category: "Instant Food & Snacks", unit: "piece", mrp: 115, selling_price: 105, cost_price: 88, stock: 60, tax: 12 },
  { barcode: "8904063200222", name: "Haldiram's Khatta Meetha 400 g", category: "Instant Food & Snacks", unit: "piece", mrp: 110, selling_price: 100, cost_price: 84, stock: 50, tax: 12 },

  // Beverages
  { barcode: "8901030010111", name: "Brooke Bond Red Label Tea 500 g", category: "Tea & Coffee", unit: "piece", mrp: 270, selling_price: 255, cost_price: 228, stock: 45, tax: 5 },
  { barcode: "8901499001115", name: "Tata Tea Gold 500 g", category: "Tea & Coffee", unit: "piece", mrp: 310, selling_price: 290, cost_price: 260, stock: 40, tax: 5 },
  { barcode: "8901058841117", name: "Nescafé Classic Instant Coffee 50 g Jar", category: "Tea & Coffee", unit: "piece", mrp: 195, selling_price: 185, cost_price: 162, stock: 35, tax: 18 },

  // Household & Cleaning
  { barcode: "8901030383789", name: "Surf Excel Easy Wash Detergent Powder 1 kg", category: "Household & Cleaning", unit: "piece", mrp: 145, selling_price: 135, cost_price: 118, stock: 55, tax: 18 },
  { barcode: "8901030383888", name: "Surf Excel Matic Top Load 1 kg", category: "Household & Cleaning", unit: "piece", mrp: 245, selling_price: 230, cost_price: 198, stock: 35, tax: 18 },
  { barcode: "8901030022222", name: "Rin Detergent Bar 250 g", category: "Household & Cleaning", unit: "piece", mrp: 20, selling_price: 20, cost_price: 16.5, stock: 120, tax: 18 },
  { barcode: "8901030366669", name: "Vim Dishwash Bar 300 g", category: "Household & Cleaning", unit: "piece", mrp: 25, selling_price: 24, cost_price: 20, stock: 100, tax: 18 },
  { barcode: "8901030367775", name: "Vim Dishwash Gel Lemon 500 ml", category: "Household & Cleaning", unit: "piece", mrp: 125, selling_price: 115, cost_price: 98, stock: 45, tax: 18 },
  { barcode: "8901030705574", name: "Dettol Original Bathing Soap 125 g", category: "Personal Care", unit: "piece", mrp: 65, selling_price: 60, cost_price: 52, stock: 65, tax: 18 },
  { barcode: "8901030706663", name: "Lifebuoy Total Soap 125 g", category: "Personal Care", unit: "piece", mrp: 38, selling_price: 36, cost_price: 30, stock: 75, tax: 18 },
  { barcode: "8901314010111", name: "Colgate Strong Teeth Toothpaste 150 g", category: "Personal Care", unit: "piece", mrp: 115, selling_price: 105, cost_price: 90, stock: 50, tax: 18 },
];

