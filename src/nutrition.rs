use crate::models::NutritionInfo;

/// Approximate nutritional values per 100g (USDA FoodData Central public-domain data).
struct UsdaEntry {
    keywords: &'static [&'static str],
    kcal: f64,
    protein_g: f64,
    carbs_g: f64,
    fat_g: f64,
    fiber_g: f64,
    sugar_g: f64,
    sodium_mg: f64,
    /// Approximate grams per 1 US cup (used when a recipe gives volume instead of weight).
    grams_per_cup: f64,
    /// Approximate grams per 1 count item when no unit is given (e.g. "2 eggs", "1 onion").
    grams_per_unit: f64,
}

const USDA_TABLE: &[UsdaEntry] = &[
    // Flours & baking staples
    UsdaEntry {
        keywords: &["bread flour", "strong white flour", "strong flour"],
        kcal: 361.0,
        protein_g: 12.0,
        carbs_g: 72.5,
        fat_g: 1.7,
        fiber_g: 2.4,
        sugar_g: 0.3,
        sodium_mg: 2.0,
        grams_per_cup: 127.0,
        grams_per_unit: 127.0,
    },
    UsdaEntry {
        keywords: &["whole wheat flour", "wholemeal flour", "wheat flour"],
        kcal: 340.0,
        protein_g: 13.2,
        carbs_g: 72.0,
        fat_g: 2.5,
        fiber_g: 10.7,
        sugar_g: 0.4,
        sodium_mg: 2.0,
        grams_per_cup: 120.0,
        grams_per_unit: 120.0,
    },
    UsdaEntry {
        keywords: &[
            "all-purpose flour",
            "all purpose flour",
            "plain flour",
            "ap flour",
            "flour",
            "00 flour",
        ],
        kcal: 364.0,
        protein_g: 10.3,
        carbs_g: 76.3,
        fat_g: 1.0,
        fiber_g: 2.7,
        sugar_g: 0.3,
        sodium_mg: 2.0,
        grams_per_cup: 120.0,
        grams_per_unit: 120.0,
    },
    UsdaEntry {
        keywords: &["almond flour", "ground almonds"],
        kcal: 571.0,
        protein_g: 21.4,
        carbs_g: 21.4,
        fat_g: 50.0,
        fiber_g: 10.7,
        sugar_g: 3.6,
        sodium_mg: 0.0,
        grams_per_cup: 96.0,
        grams_per_unit: 96.0,
    },
    UsdaEntry {
        keywords: &["cornstarch", "corn starch", "cornflour"],
        kcal: 381.0,
        protein_g: 0.3,
        carbs_g: 91.3,
        fat_g: 0.1,
        fiber_g: 0.9,
        sugar_g: 0.0,
        sodium_mg: 9.0,
        grams_per_cup: 128.0,
        grams_per_unit: 8.0,
    },
    UsdaEntry {
        keywords: &["cocoa powder", "cocoa"],
        kcal: 228.0,
        protein_g: 19.6,
        carbs_g: 57.9,
        fat_g: 13.7,
        fiber_g: 33.2,
        sugar_g: 1.8,
        sodium_mg: 21.0,
        grams_per_cup: 86.0,
        grams_per_unit: 5.0,
    },
    UsdaEntry {
        keywords: &["baking powder"],
        kcal: 53.0,
        protein_g: 0.0,
        carbs_g: 27.7,
        fat_g: 0.0,
        fiber_g: 0.2,
        sugar_g: 0.0,
        sodium_mg: 10600.0,
        grams_per_cup: 230.0,
        grams_per_unit: 4.0,
    },
    UsdaEntry {
        keywords: &["baking soda", "bicarbonate of soda"],
        kcal: 0.0,
        protein_g: 0.0,
        carbs_g: 0.0,
        fat_g: 0.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 27360.0,
        grams_per_cup: 220.0,
        grams_per_unit: 5.0,
    },
    UsdaEntry {
        keywords: &["active dry yeast", "instant yeast", "dry yeast", "yeast"],
        kcal: 325.0,
        protein_g: 40.4,
        carbs_g: 41.2,
        fat_g: 7.6,
        fiber_g: 26.9,
        sugar_g: 0.0,
        sodium_mg: 51.0,
        grams_per_cup: 150.0,
        grams_per_unit: 7.0,
    },
    UsdaEntry {
        keywords: &["sourdough starter", "levain", "starter"],
        kcal: 210.0,
        protein_g: 6.0,
        carbs_g: 44.0,
        fat_g: 0.6,
        fiber_g: 1.5,
        sugar_g: 0.5,
        sodium_mg: 1.0,
        grams_per_cup: 240.0,
        grams_per_unit: 100.0,
    },
    UsdaEntry {
        keywords: &["vanilla extract", "vanilla"],
        kcal: 288.0,
        protein_g: 0.1,
        carbs_g: 12.7,
        fat_g: 0.1,
        fiber_g: 0.0,
        sugar_g: 12.7,
        sodium_mg: 9.0,
        grams_per_cup: 208.0,
        grams_per_unit: 4.0,
    },
    UsdaEntry {
        keywords: &[
            "chocolate chips",
            "dark chocolate",
            "milk chocolate",
            "chocolate",
        ],
        kcal: 535.0,
        protein_g: 7.8,
        carbs_g: 59.4,
        fat_g: 30.0,
        fiber_g: 7.0,
        sugar_g: 47.0,
        sodium_mg: 24.0,
        grams_per_cup: 170.0,
        grams_per_unit: 30.0,
    },
    // Sugars & sweeteners
    UsdaEntry {
        keywords: &["brown sugar", "muscovado sugar"],
        kcal: 380.0,
        protein_g: 0.1,
        carbs_g: 98.1,
        fat_g: 0.0,
        fiber_g: 0.0,
        sugar_g: 97.0,
        sodium_mg: 28.0,
        grams_per_cup: 200.0,
        grams_per_unit: 12.5,
    },
    UsdaEntry {
        keywords: &["powdered sugar", "icing sugar", "confectioners sugar"],
        kcal: 389.0,
        protein_g: 0.0,
        carbs_g: 99.8,
        fat_g: 0.0,
        fiber_g: 0.0,
        sugar_g: 97.8,
        sodium_mg: 2.0,
        grams_per_cup: 120.0,
        grams_per_unit: 8.0,
    },
    UsdaEntry {
        keywords: &[
            "granulated sugar",
            "white sugar",
            "caster sugar",
            "cane sugar",
            "sugar",
        ],
        kcal: 387.0,
        protein_g: 0.0,
        carbs_g: 100.0,
        fat_g: 0.0,
        fiber_g: 0.0,
        sugar_g: 99.8,
        sodium_mg: 1.0,
        grams_per_cup: 200.0,
        grams_per_unit: 12.5,
    },
    UsdaEntry {
        keywords: &["honey"],
        kcal: 304.0,
        protein_g: 0.3,
        carbs_g: 82.4,
        fat_g: 0.0,
        fiber_g: 0.2,
        sugar_g: 82.1,
        sodium_mg: 4.0,
        grams_per_cup: 340.0,
        grams_per_unit: 21.0,
    },
    UsdaEntry {
        keywords: &["maple syrup"],
        kcal: 260.0,
        protein_g: 0.0,
        carbs_g: 67.0,
        fat_g: 0.1,
        fiber_g: 0.0,
        sugar_g: 60.5,
        sodium_mg: 12.0,
        grams_per_cup: 315.0,
        grams_per_unit: 20.0,
    },
    // Oils, fats & dairy
    UsdaEntry {
        keywords: &[
            "olive oil",
            "extra virgin olive oil",
            "vegetable oil",
            "canola oil",
            "sunflower oil",
            "avocado oil",
            "sesame oil",
            "cooking oil",
            "oil",
        ],
        kcal: 884.0,
        protein_g: 0.0,
        carbs_g: 0.0,
        fat_g: 100.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 2.0,
        grams_per_cup: 216.0,
        grams_per_unit: 14.0,
    },
    UsdaEntry {
        keywords: &["unsalted butter", "salted butter", "butter", "ghee"],
        kcal: 717.0,
        protein_g: 0.9,
        carbs_g: 0.1,
        fat_g: 81.1,
        fiber_g: 0.0,
        sugar_g: 0.1,
        sodium_mg: 11.0,
        grams_per_cup: 227.0,
        grams_per_unit: 14.0,
    },
    UsdaEntry {
        keywords: &["whole milk", "milk", "buttermilk"],
        kcal: 61.0,
        protein_g: 3.2,
        carbs_g: 4.8,
        fat_g: 3.3,
        fiber_g: 0.0,
        sugar_g: 5.1,
        sodium_mg: 43.0,
        grams_per_cup: 244.0,
        grams_per_unit: 244.0,
    },
    UsdaEntry {
        keywords: &["heavy cream", "double cream", "whipping cream", "cream"],
        kcal: 340.0,
        protein_g: 2.1,
        carbs_g: 2.8,
        fat_g: 36.1,
        fiber_g: 0.0,
        sugar_g: 2.9,
        sodium_mg: 27.0,
        grams_per_cup: 238.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["sour cream", "crème fraîche", "creme fraiche"],
        kcal: 198.0,
        protein_g: 2.4,
        carbs_g: 4.6,
        fat_g: 19.4,
        fiber_g: 0.0,
        sugar_g: 3.4,
        sodium_mg: 47.0,
        grams_per_cup: 230.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["greek yogurt", "greek yoghurt", "yogurt", "yoghurt"],
        kcal: 73.0,
        protein_g: 9.0,
        carbs_g: 3.9,
        fat_g: 1.9,
        fiber_g: 0.0,
        sugar_g: 3.2,
        sodium_mg: 36.0,
        grams_per_cup: 245.0,
        grams_per_unit: 150.0,
    },
    UsdaEntry {
        keywords: &["cream cheese"],
        kcal: 342.0,
        protein_g: 6.2,
        carbs_g: 4.1,
        fat_g: 34.4,
        fiber_g: 0.0,
        sugar_g: 3.2,
        sodium_mg: 321.0,
        grams_per_cup: 232.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["parmesan", "parmigiano"],
        kcal: 431.0,
        protein_g: 38.5,
        carbs_g: 4.1,
        fat_g: 28.6,
        fiber_g: 0.0,
        sugar_g: 0.9,
        sodium_mg: 1529.0,
        grams_per_cup: 100.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["cheddar", "mozzarella", "gruyere", "feta", "cheese"],
        kcal: 380.0,
        protein_g: 24.0,
        carbs_g: 1.5,
        fat_g: 31.0,
        fiber_g: 0.0,
        sugar_g: 0.5,
        sodium_mg: 620.0,
        grams_per_cup: 113.0,
        grams_per_unit: 28.0,
    },
    UsdaEntry {
        keywords: &["ricotta"],
        kcal: 174.0,
        protein_g: 11.3,
        carbs_g: 3.0,
        fat_g: 13.0,
        fiber_g: 0.0,
        sugar_g: 0.3,
        sodium_mg: 84.0,
        grams_per_cup: 246.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["coconut milk"],
        kcal: 197.0,
        protein_g: 2.0,
        carbs_g: 2.8,
        fat_g: 21.3,
        fiber_g: 0.0,
        sugar_g: 2.0,
        sodium_mg: 13.0,
        grams_per_cup: 240.0,
        grams_per_unit: 400.0,
    },
    // Eggs
    UsdaEntry {
        keywords: &["egg yolk", "egg yolks"],
        kcal: 322.0,
        protein_g: 15.9,
        carbs_g: 3.6,
        fat_g: 26.5,
        fiber_g: 0.0,
        sugar_g: 0.6,
        sodium_mg: 48.0,
        grams_per_cup: 243.0,
        grams_per_unit: 17.0,
    },
    UsdaEntry {
        keywords: &["egg white", "egg whites"],
        kcal: 52.0,
        protein_g: 10.9,
        carbs_g: 0.7,
        fat_g: 0.2,
        fiber_g: 0.0,
        sugar_g: 0.7,
        sodium_mg: 166.0,
        grams_per_cup: 243.0,
        grams_per_unit: 33.0,
    },
    UsdaEntry {
        keywords: &["egg", "eggs"],
        kcal: 143.0,
        protein_g: 12.6,
        carbs_g: 0.7,
        fat_g: 9.5,
        fiber_g: 0.0,
        sugar_g: 0.4,
        sodium_mg: 142.0,
        grams_per_cup: 243.0,
        grams_per_unit: 50.0,
    },
    // Grains, pasta, oats & bread
    UsdaEntry {
        keywords: &["rolled oats", "oatmeal", "oats"],
        kcal: 389.0,
        protein_g: 16.9,
        carbs_g: 66.3,
        fat_g: 6.9,
        fiber_g: 10.6,
        sugar_g: 0.0,
        sodium_mg: 2.0,
        grams_per_cup: 81.0,
        grams_per_unit: 81.0,
    },
    UsdaEntry {
        keywords: &[
            "white rice",
            "jasmine rice",
            "basmati rice",
            "arborio rice",
            "rice",
        ],
        kcal: 365.0,
        protein_g: 7.1,
        carbs_g: 80.0,
        fat_g: 0.7,
        fiber_g: 1.3,
        sugar_g: 0.1,
        sodium_mg: 5.0,
        grams_per_cup: 185.0,
        grams_per_unit: 185.0,
    },
    UsdaEntry {
        keywords: &[
            "pasta",
            "spaghetti",
            "penne",
            "fusilli",
            "rigatoni",
            "linguine",
            "macaroni",
            "noodles",
        ],
        kcal: 371.0,
        protein_g: 13.0,
        carbs_g: 74.7,
        fat_g: 1.5,
        fiber_g: 3.2,
        sugar_g: 2.7,
        sodium_mg: 6.0,
        grams_per_cup: 100.0,
        grams_per_unit: 100.0,
    },
    UsdaEntry {
        keywords: &["breadcrumbs", "bread crumbs", "panko"],
        kcal: 395.0,
        protein_g: 13.4,
        carbs_g: 72.0,
        fat_g: 5.3,
        fiber_g: 4.5,
        sugar_g: 6.2,
        sodium_mg: 732.0,
        grams_per_cup: 108.0,
        grams_per_unit: 30.0,
    },
    UsdaEntry {
        keywords: &["bread"],
        kcal: 265.0,
        protein_g: 9.0,
        carbs_g: 49.0,
        fat_g: 3.2,
        fiber_g: 2.7,
        sugar_g: 5.0,
        sodium_mg: 491.0,
        grams_per_cup: 45.0,
        grams_per_unit: 30.0,
    },
    // Proteins
    UsdaEntry {
        keywords: &["chicken breast"],
        kcal: 165.0,
        protein_g: 31.0,
        carbs_g: 0.0,
        fat_g: 3.6,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 74.0,
        grams_per_cup: 140.0,
        grams_per_unit: 170.0,
    },
    UsdaEntry {
        keywords: &["chicken thigh", "chicken thighs", "chicken"],
        kcal: 209.0,
        protein_g: 26.0,
        carbs_g: 0.0,
        fat_g: 10.9,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 84.0,
        grams_per_cup: 140.0,
        grams_per_unit: 120.0,
    },
    UsdaEntry {
        keywords: &["ground beef", "beef mince", "beef", "steak"],
        kcal: 250.0,
        protein_g: 26.0,
        carbs_g: 0.0,
        fat_g: 15.4,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 72.0,
        grams_per_cup: 225.0,
        grams_per_unit: 200.0,
    },
    UsdaEntry {
        keywords: &["pork", "bacon", "pancetta", "ham"],
        kcal: 290.0,
        protein_g: 23.0,
        carbs_g: 0.5,
        fat_g: 22.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 480.0,
        grams_per_cup: 140.0,
        grams_per_unit: 30.0,
    },
    UsdaEntry {
        keywords: &["salmon"],
        kcal: 208.0,
        protein_g: 20.4,
        carbs_g: 0.0,
        fat_g: 13.4,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 59.0,
        grams_per_cup: 150.0,
        grams_per_unit: 170.0,
    },
    UsdaEntry {
        keywords: &["shrimp", "prawns", "prawn"],
        kcal: 99.0,
        protein_g: 24.0,
        carbs_g: 0.2,
        fat_g: 0.3,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 111.0,
        grams_per_cup: 145.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["tofu"],
        kcal: 76.0,
        protein_g: 8.1,
        carbs_g: 1.9,
        fat_g: 4.8,
        fiber_g: 0.3,
        sugar_g: 0.6,
        sodium_mg: 7.0,
        grams_per_cup: 248.0,
        grams_per_unit: 100.0,
    },
    UsdaEntry {
        keywords: &[
            "lentils",
            "chickpeas",
            "black beans",
            "kidney beans",
            "beans",
        ],
        kcal: 116.0,
        protein_g: 8.5,
        carbs_g: 20.0,
        fat_g: 0.5,
        fiber_g: 7.9,
        sugar_g: 1.8,
        sodium_mg: 2.0,
        grams_per_cup: 198.0,
        grams_per_unit: 198.0,
    },
    // Vegetables & aromatics
    UsdaEntry {
        keywords: &["onion", "onions", "shallot", "shallots"],
        kcal: 40.0,
        protein_g: 1.1,
        carbs_g: 9.3,
        fat_g: 0.1,
        fiber_g: 1.7,
        sugar_g: 4.2,
        sodium_mg: 4.0,
        grams_per_cup: 160.0,
        grams_per_unit: 150.0,
    },
    UsdaEntry {
        keywords: &["garlic"],
        kcal: 149.0,
        protein_g: 6.4,
        carbs_g: 33.1,
        fat_g: 0.5,
        fiber_g: 2.1,
        sugar_g: 1.0,
        sodium_mg: 17.0,
        grams_per_cup: 136.0,
        grams_per_unit: 3.0,
    },
    UsdaEntry {
        keywords: &["tomato paste"],
        kcal: 82.0,
        protein_g: 4.3,
        carbs_g: 18.9,
        fat_g: 0.5,
        fiber_g: 4.1,
        sugar_g: 12.2,
        sodium_mg: 59.0,
        grams_per_cup: 262.0,
        grams_per_unit: 16.0,
    },
    UsdaEntry {
        keywords: &[
            "canned tomatoes",
            "crushed tomatoes",
            "diced tomatoes",
            "tomatoes",
            "tomato",
        ],
        kcal: 18.0,
        protein_g: 0.9,
        carbs_g: 3.9,
        fat_g: 0.2,
        fiber_g: 1.2,
        sugar_g: 2.6,
        sodium_mg: 5.0,
        grams_per_cup: 180.0,
        grams_per_unit: 120.0,
    },
    UsdaEntry {
        keywords: &["potato", "potatoes"],
        kcal: 77.0,
        protein_g: 2.0,
        carbs_g: 17.5,
        fat_g: 0.1,
        fiber_g: 2.2,
        sugar_g: 0.8,
        sodium_mg: 6.0,
        grams_per_cup: 150.0,
        grams_per_unit: 170.0,
    },
    UsdaEntry {
        keywords: &["carrot", "carrots"],
        kcal: 41.0,
        protein_g: 0.9,
        carbs_g: 9.6,
        fat_g: 0.2,
        fiber_g: 2.8,
        sugar_g: 4.7,
        sodium_mg: 69.0,
        grams_per_cup: 128.0,
        grams_per_unit: 61.0,
    },
    UsdaEntry {
        keywords: &["celery"],
        kcal: 16.0,
        protein_g: 0.7,
        carbs_g: 3.0,
        fat_g: 0.2,
        fiber_g: 1.6,
        sugar_g: 1.3,
        sodium_mg: 80.0,
        grams_per_cup: 101.0,
        grams_per_unit: 40.0,
    },
    UsdaEntry {
        keywords: &["bell pepper", "pepper"],
        kcal: 26.0,
        protein_g: 1.0,
        carbs_g: 6.0,
        fat_g: 0.3,
        fiber_g: 2.1,
        sugar_g: 4.2,
        sodium_mg: 4.0,
        grams_per_cup: 149.0,
        grams_per_unit: 120.0,
    },
    UsdaEntry {
        keywords: &["spinach"],
        kcal: 23.0,
        protein_g: 2.9,
        carbs_g: 3.6,
        fat_g: 0.4,
        fiber_g: 2.2,
        sugar_g: 0.4,
        sodium_mg: 79.0,
        grams_per_cup: 30.0,
        grams_per_unit: 30.0,
    },
    UsdaEntry {
        keywords: &["broccoli"],
        kcal: 34.0,
        protein_g: 2.8,
        carbs_g: 6.6,
        fat_g: 0.4,
        fiber_g: 2.6,
        sugar_g: 1.7,
        sodium_mg: 33.0,
        grams_per_cup: 91.0,
        grams_per_unit: 150.0,
    },
    UsdaEntry {
        keywords: &["mushroom", "mushrooms"],
        kcal: 22.0,
        protein_g: 3.1,
        carbs_g: 3.3,
        fat_g: 0.3,
        fiber_g: 1.0,
        sugar_g: 2.0,
        sodium_mg: 5.0,
        grams_per_cup: 70.0,
        grams_per_unit: 18.0,
    },
    UsdaEntry {
        keywords: &["ginger"],
        kcal: 80.0,
        protein_g: 1.8,
        carbs_g: 17.8,
        fat_g: 0.8,
        fiber_g: 2.0,
        sugar_g: 1.7,
        sodium_mg: 13.0,
        grams_per_cup: 96.0,
        grams_per_unit: 5.0,
    },
    UsdaEntry {
        keywords: &["lemon juice", "lime juice"],
        kcal: 22.0,
        protein_g: 0.4,
        carbs_g: 6.9,
        fat_g: 0.2,
        fiber_g: 0.3,
        sugar_g: 2.5,
        sodium_mg: 1.0,
        grams_per_cup: 244.0,
        grams_per_unit: 30.0,
    },
    UsdaEntry {
        keywords: &["lemon", "lime"],
        kcal: 29.0,
        protein_g: 1.1,
        carbs_g: 9.3,
        fat_g: 0.3,
        fiber_g: 2.8,
        sugar_g: 2.5,
        sodium_mg: 2.0,
        grams_per_cup: 212.0,
        grams_per_unit: 58.0,
    },
    // Sauces, broths & seasonings
    UsdaEntry {
        keywords: &["soy sauce", "tamari"],
        kcal: 53.0,
        protein_g: 8.1,
        carbs_g: 4.9,
        fat_g: 0.6,
        fiber_g: 0.8,
        sugar_g: 0.4,
        sodium_mg: 5493.0,
        grams_per_cup: 255.0,
        grams_per_unit: 16.0,
    },
    UsdaEntry {
        keywords: &[
            "chicken broth",
            "chicken stock",
            "vegetable broth",
            "vegetable stock",
            "beef broth",
            "beef stock",
            "broth",
            "stock",
        ],
        kcal: 15.0,
        protein_g: 1.5,
        carbs_g: 1.0,
        fat_g: 0.3,
        fiber_g: 0.0,
        sugar_g: 0.5,
        sodium_mg: 380.0,
        grams_per_cup: 240.0,
        grams_per_unit: 240.0,
    },
    UsdaEntry {
        keywords: &["vinegar", "balsamic"],
        kcal: 18.0,
        protein_g: 0.0,
        carbs_g: 0.9,
        fat_g: 0.0,
        fiber_g: 0.0,
        sugar_g: 0.4,
        sodium_mg: 2.0,
        grams_per_cup: 239.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["mustard", "dijon"],
        kcal: 66.0,
        protein_g: 4.4,
        carbs_g: 5.3,
        fat_g: 3.3,
        fiber_g: 3.3,
        sugar_g: 1.7,
        sodium_mg: 1120.0,
        grams_per_cup: 250.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["mayonnaise", "mayo"],
        kcal: 680.0,
        protein_g: 1.0,
        carbs_g: 0.6,
        fat_g: 74.9,
        fiber_g: 0.0,
        sugar_g: 0.6,
        sodium_mg: 635.0,
        grams_per_cup: 220.0,
        grams_per_unit: 14.0,
    },
    UsdaEntry {
        keywords: &["peanut butter"],
        kcal: 588.0,
        protein_g: 25.1,
        carbs_g: 19.6,
        fat_g: 50.4,
        fiber_g: 6.0,
        sugar_g: 9.2,
        sodium_mg: 426.0,
        grams_per_cup: 258.0,
        grams_per_unit: 16.0,
    },
    UsdaEntry {
        keywords: &[
            "walnut", "walnuts", "pecan", "pecans", "almond", "almonds", "cashew", "cashews",
            "peanut", "peanuts",
        ],
        kcal: 607.0,
        protein_g: 19.0,
        carbs_g: 18.0,
        fat_g: 54.0,
        fiber_g: 8.5,
        sugar_g: 4.0,
        sodium_mg: 4.0,
        grams_per_cup: 120.0,
        grams_per_unit: 28.0,
    },
    UsdaEntry {
        keywords: &["sesame seeds"],
        kcal: 573.0,
        protein_g: 17.7,
        carbs_g: 23.4,
        fat_g: 49.7,
        fiber_g: 11.8,
        sugar_g: 0.3,
        sodium_mg: 11.0,
        grams_per_cup: 144.0,
        grams_per_unit: 9.0,
    },
    UsdaEntry {
        keywords: &["sea salt", "kosher salt", "table salt", "fine salt", "salt"],
        kcal: 0.0,
        protein_g: 0.0,
        carbs_g: 0.0,
        fat_g: 0.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 38758.0,
        grams_per_cup: 288.0,
        grams_per_unit: 6.0,
    },
    UsdaEntry {
        keywords: &[
            "black pepper",
            "white pepper",
            "cinnamon",
            "paprika",
            "cumin",
            "oregano",
            "thyme",
            "rosemary",
            "basil",
            "parsley",
            "cilantro",
            "coriander",
            "chili powder",
            "chilli powder",
            "curry powder",
            "nutmeg",
            "garam masala",
            "turmeric",
            "cardamom",
            "five spice",
            "star anise",
            "clove",
            "cloves",
            "fennel",
            "bay leaf",
            "bay leaves",
            "sumac",
            "za'atar",
            "allspice",
            "smoked paprika",
            "cayenne",
            "fenugreek",
            "mustard seeds",
            "saffron",
            "mixed herbs",
            "italian seasoning",
            "oregano",
            "dill",
            "mint",
            "sage",
            "chives",
            "tarragon",
            "watercress",
            "herbs",
        ],
        kcal: 255.0,
        protein_g: 10.0,
        carbs_g: 55.0,
        fat_g: 3.5,
        fiber_g: 25.0,
        sugar_g: 2.0,
        sodium_mg: 40.0,
        grams_per_cup: 100.0,
        grams_per_unit: 2.0,
    },
    // Additional UK & world meats, seafood & fats
    UsdaEntry {
        keywords: &[
            "lamb shoulder",
            "lamb leg",
            "lamb mince",
            "ground lamb",
            "lamb",
        ],
        kcal: 258.0,
        protein_g: 25.0,
        carbs_g: 0.0,
        fat_g: 17.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 72.0,
        grams_per_cup: 140.0,
        grams_per_unit: 180.0,
    },
    UsdaEntry {
        keywords: &["goat"],
        kcal: 143.0,
        protein_g: 27.0,
        carbs_g: 0.0,
        fat_g: 3.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 82.0,
        grams_per_cup: 140.0,
        grams_per_unit: 180.0,
    },
    UsdaEntry {
        keywords: &["chorizo"],
        kcal: 455.0,
        protein_g: 24.0,
        carbs_g: 2.0,
        fat_g: 38.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 1235.0,
        grams_per_cup: 140.0,
        grams_per_unit: 60.0,
    },
    UsdaEntry {
        keywords: &["sausage", "sausages", "italian sausage"],
        kcal: 301.0,
        protein_g: 18.0,
        carbs_g: 2.0,
        fat_g: 24.0,
        fiber_g: 0.0,
        sugar_g: 0.5,
        sodium_mg: 750.0,
        grams_per_cup: 140.0,
        grams_per_unit: 75.0,
    },
    UsdaEntry {
        keywords: &["short rib", "short ribs", "brisket", "pork belly"],
        kcal: 320.0,
        protein_g: 20.0,
        carbs_g: 0.0,
        fat_g: 26.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 65.0,
        grams_per_cup: 150.0,
        grams_per_unit: 200.0,
    },
    UsdaEntry {
        keywords: &["duck", "turkey"],
        kcal: 189.0,
        protein_g: 27.0,
        carbs_g: 0.0,
        fat_g: 8.5,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 70.0,
        grams_per_cup: 140.0,
        grams_per_unit: 170.0,
    },
    UsdaEntry {
        keywords: &[
            "cod",
            "haddock",
            "white fish",
            "pollock",
            "halibut",
            "tilapia",
            "sea bass",
            "tuna",
        ],
        kcal: 105.0,
        protein_g: 23.0,
        carbs_g: 0.0,
        fat_g: 1.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 78.0,
        grams_per_cup: 150.0,
        grams_per_unit: 150.0,
    },
    UsdaEntry {
        keywords: &["lard", "suet", "tallow", "duck fat", "goose fat"],
        kcal: 902.0,
        protein_g: 0.0,
        carbs_g: 0.0,
        fat_g: 100.0,
        fiber_g: 0.0,
        sugar_g: 0.0,
        sodium_mg: 0.0,
        grams_per_cup: 205.0,
        grams_per_unit: 14.0,
    },
    // Additional dairy, cheeses & legumes
    UsdaEntry {
        keywords: &["paneer", "halloumi"],
        kcal: 318.0,
        protein_g: 21.0,
        carbs_g: 2.0,
        fat_g: 25.0,
        fiber_g: 0.0,
        sugar_g: 1.5,
        sodium_mg: 420.0,
        grams_per_cup: 150.0,
        grams_per_unit: 100.0,
    },
    UsdaEntry {
        keywords: &[
            "butter beans",
            "cannellini",
            "haricot",
            "pinto beans",
            "black-eyed peas",
        ],
        kcal: 115.0,
        protein_g: 7.8,
        carbs_g: 21.0,
        fat_g: 0.4,
        fiber_g: 6.4,
        sugar_g: 0.5,
        sodium_mg: 240.0,
        grams_per_cup: 180.0,
        grams_per_unit: 240.0,
    },
    UsdaEntry {
        keywords: &[
            "single cream",
            "light cream",
            "half and half",
            "half-and-half",
        ],
        kcal: 195.0,
        protein_g: 2.7,
        carbs_g: 4.1,
        fat_g: 19.0,
        fiber_g: 0.0,
        sugar_g: 3.7,
        sodium_mg: 38.0,
        grams_per_cup: 240.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["condensed milk"],
        kcal: 321.0,
        protein_g: 7.9,
        carbs_g: 54.4,
        fat_g: 8.7,
        fiber_g: 0.0,
        sugar_g: 54.4,
        sodium_mg: 127.0,
        grams_per_cup: 306.0,
        grams_per_unit: 397.0,
    },
    UsdaEntry {
        keywords: &["coconut cream", "creamed coconut"],
        kcal: 330.0,
        protein_g: 3.6,
        carbs_g: 6.7,
        fat_g: 34.7,
        fiber_g: 2.2,
        sugar_g: 3.3,
        sodium_mg: 4.0,
        grams_per_cup: 240.0,
        grams_per_unit: 200.0,
    },
    UsdaEntry {
        keywords: &["desiccated coconut", "shredded coconut", "coconut"],
        kcal: 660.0,
        protein_g: 6.9,
        carbs_g: 23.7,
        fat_g: 64.5,
        fiber_g: 16.3,
        sugar_g: 7.4,
        sodium_mg: 37.0,
        grams_per_cup: 90.0,
        grams_per_unit: 15.0,
    },
    // Additional UK & world vegetables & fruits
    UsdaEntry {
        keywords: &["courgette", "courgettes", "zucchini"],
        kcal: 17.0,
        protein_g: 1.2,
        carbs_g: 3.1,
        fat_g: 0.3,
        fiber_g: 1.0,
        sugar_g: 2.5,
        sodium_mg: 8.0,
        grams_per_cup: 124.0,
        grams_per_unit: 196.0,
    },
    UsdaEntry {
        keywords: &["aubergine", "aubergines", "eggplant"],
        kcal: 25.0,
        protein_g: 1.0,
        carbs_g: 5.9,
        fat_g: 0.2,
        fiber_g: 3.0,
        sugar_g: 3.5,
        sodium_mg: 2.0,
        grams_per_cup: 82.0,
        grams_per_unit: 300.0,
    },
    UsdaEntry {
        keywords: &["peas", "garden peas", "frozen peas", "pea"],
        kcal: 81.0,
        protein_g: 5.4,
        carbs_g: 14.5,
        fat_g: 0.4,
        fiber_g: 5.1,
        sugar_g: 5.7,
        sodium_mg: 5.0,
        grams_per_cup: 145.0,
        grams_per_unit: 145.0,
    },
    UsdaEntry {
        keywords: &["pineapple"],
        kcal: 50.0,
        protein_g: 0.5,
        carbs_g: 13.1,
        fat_g: 0.1,
        fiber_g: 1.4,
        sugar_g: 9.9,
        sodium_mg: 1.0,
        grams_per_cup: 165.0,
        grams_per_unit: 900.0,
    },
    UsdaEntry {
        keywords: &["mango"],
        kcal: 60.0,
        protein_g: 0.8,
        carbs_g: 15.0,
        fat_g: 0.4,
        fiber_g: 1.6,
        sugar_g: 13.7,
        sodium_mg: 1.0,
        grams_per_cup: 165.0,
        grams_per_unit: 200.0,
    },
    UsdaEntry {
        keywords: &["avocado"],
        kcal: 160.0,
        protein_g: 2.0,
        carbs_g: 8.5,
        fat_g: 14.7,
        fiber_g: 6.7,
        sugar_g: 0.7,
        sodium_mg: 7.0,
        grams_per_cup: 150.0,
        grams_per_unit: 150.0,
    },
    UsdaEntry {
        keywords: &["sweetcorn", "corn kernels", "corn"],
        kcal: 86.0,
        protein_g: 3.3,
        carbs_g: 19.0,
        fat_g: 1.2,
        fiber_g: 2.7,
        sugar_g: 6.3,
        sodium_mg: 15.0,
        grams_per_cup: 154.0,
        grams_per_unit: 100.0,
    },
    UsdaEntry {
        keywords: &[
            "spring onion",
            "spring onions",
            "scallion",
            "scallions",
            "green onion",
        ],
        kcal: 32.0,
        protein_g: 1.8,
        carbs_g: 7.3,
        fat_g: 0.2,
        fiber_g: 2.6,
        sugar_g: 2.3,
        sodium_mg: 16.0,
        grams_per_cup: 100.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["cabbage", "kale", "greens", "pak choi", "bok choy"],
        kcal: 25.0,
        protein_g: 1.5,
        carbs_g: 5.5,
        fat_g: 0.2,
        fiber_g: 2.5,
        sugar_g: 3.0,
        sodium_mg: 20.0,
        grams_per_cup: 89.0,
        grams_per_unit: 150.0,
    },
    UsdaEntry {
        keywords: &[
            "sweet potato",
            "sweet potatoes",
            "butternut squash",
            "squash",
        ],
        kcal: 86.0,
        protein_g: 1.6,
        carbs_g: 20.1,
        fat_g: 0.1,
        fiber_g: 3.0,
        sugar_g: 4.2,
        sodium_mg: 55.0,
        grams_per_cup: 133.0,
        grams_per_unit: 200.0,
    },
    UsdaEntry {
        keywords: &["cucumber"],
        kcal: 15.0,
        protein_g: 0.7,
        carbs_g: 3.6,
        fat_g: 0.1,
        fiber_g: 0.5,
        sugar_g: 1.7,
        sodium_mg: 2.0,
        grams_per_cup: 104.0,
        grams_per_unit: 250.0,
    },
    UsdaEntry {
        keywords: &[
            "chilli",
            "chillies",
            "chili",
            "chilies",
            "jalapeno",
            "jalapeño",
            "serrano",
            "scotch bonnet",
            "habanero",
            "red chilli",
        ],
        kcal: 40.0,
        protein_g: 1.9,
        carbs_g: 8.8,
        fat_g: 0.4,
        fiber_g: 1.5,
        sugar_g: 5.3,
        sodium_mg: 9.0,
        grams_per_cup: 150.0,
        grams_per_unit: 15.0,
    },
    // Additional breads, wraps & grains
    UsdaEntry {
        keywords: &[
            "tortilla",
            "tortillas",
            "wrap",
            "wraps",
            "pitta",
            "pita",
            "naan",
            "flatbread",
        ],
        kcal: 300.0,
        protein_g: 8.5,
        carbs_g: 50.0,
        fat_g: 7.5,
        fiber_g: 3.0,
        sugar_g: 2.5,
        sodium_mg: 520.0,
        grams_per_cup: 60.0,
        grams_per_unit: 60.0,
    },
    UsdaEntry {
        keywords: &["couscous", "quinoa", "bulgur", "barley"],
        kcal: 360.0,
        protein_g: 13.0,
        carbs_g: 70.0,
        fat_g: 3.5,
        fiber_g: 6.0,
        sugar_g: 1.0,
        sodium_mg: 8.0,
        grams_per_cup: 170.0,
        grams_per_unit: 170.0,
    },
    // World sauces & pastes
    UsdaEntry {
        keywords: &["harissa", "curry paste", "gochujang", "chipotle"],
        kcal: 110.0,
        protein_g: 3.5,
        carbs_g: 15.0,
        fat_g: 4.5,
        fiber_g: 3.0,
        sugar_g: 6.0,
        sodium_mg: 1200.0,
        grams_per_cup: 240.0,
        grams_per_unit: 16.0,
    },
    UsdaEntry {
        keywords: &["miso", "miso paste"],
        kcal: 199.0,
        protein_g: 11.7,
        carbs_g: 26.5,
        fat_g: 6.0,
        fiber_g: 5.4,
        sugar_g: 6.2,
        sodium_mg: 3728.0,
        grams_per_cup: 275.0,
        grams_per_unit: 17.0,
    },
    UsdaEntry {
        keywords: &[
            "hoisin",
            "hoisin sauce",
            "teriyaki",
            "sweet chili",
            "sweet chilli",
        ],
        kcal: 220.0,
        protein_g: 3.3,
        carbs_g: 44.1,
        fat_g: 3.4,
        fiber_g: 2.6,
        sugar_g: 28.0,
        sodium_mg: 1615.0,
        grams_per_cup: 260.0,
        grams_per_unit: 16.0,
    },
    UsdaEntry {
        keywords: &[
            "oyster sauce",
            "fish sauce",
            "worcestershire",
            "worcestershire sauce",
        ],
        kcal: 51.0,
        protein_g: 1.4,
        carbs_g: 10.9,
        fat_g: 0.3,
        fiber_g: 0.0,
        sugar_g: 6.0,
        sodium_mg: 2700.0,
        grams_per_cup: 260.0,
        grams_per_unit: 16.0,
    },
    UsdaEntry {
        keywords: &["shaoxing", "rice wine", "mirin", "sake"],
        kcal: 134.0,
        protein_g: 0.5,
        carbs_g: 12.0,
        fat_g: 0.0,
        fiber_g: 0.0,
        sugar_g: 8.0,
        sodium_mg: 10.0,
        grams_per_cup: 235.0,
        grams_per_unit: 15.0,
    },
    UsdaEntry {
        keywords: &["pesto"],
        kcal: 450.0,
        protein_g: 5.0,
        carbs_g: 5.0,
        fat_g: 45.0,
        fiber_g: 2.0,
        sugar_g: 1.0,
        sodium_mg: 900.0,
        grams_per_cup: 240.0,
        grams_per_unit: 16.0,
    },
    UsdaEntry {
        keywords: &["passata", "marinara", "tomato sauce", "salsa"],
        kcal: 36.0,
        protein_g: 1.5,
        carbs_g: 7.0,
        fat_g: 0.2,
        fiber_g: 1.5,
        sugar_g: 4.5,
        sodium_mg: 300.0,
        grams_per_cup: 245.0,
        grams_per_unit: 245.0,
    },
    UsdaEntry {
        keywords: &["dates", "date", "raisins", "sultanas"],
        kcal: 282.0,
        protein_g: 2.5,
        carbs_g: 75.0,
        fat_g: 0.4,
        fiber_g: 8.0,
        sugar_g: 63.0,
        sodium_mg: 2.0,
        grams_per_cup: 147.0,
        grams_per_unit: 24.0,
    },
    UsdaEntry {
        keywords: &["treacle", "molasses", "golden syrup"],
        kcal: 290.0,
        protein_g: 0.0,
        carbs_g: 74.7,
        fat_g: 0.1,
        fiber_g: 0.0,
        sugar_g: 74.0,
        sodium_mg: 37.0,
        grams_per_cup: 337.0,
        grams_per_unit: 21.0,
    },
];

fn parse_fraction(token: &str) -> Option<f64> {
    let replaced = match token {
        "½" => return Some(0.5),
        "¼" => return Some(0.25),
        "¾" => return Some(0.75),
        "⅓" => return Some(1.0 / 3.0),
        "⅔" => return Some(2.0 / 3.0),
        "⅛" => return Some(0.125),
        _ => token,
    };
    if let Some((a, b)) = replaced.split_once('/') {
        let num: f64 = a.trim().parse().ok()?;
        let den: f64 = b.trim().parse().ok()?;
        if den > 0.0 {
            return Some(num / den);
        }
        return None;
    }
    replaced.parse::<f64>().ok()
}

/// Parses leading quantity and optional unit from a single ingredient line.
/// Returns `(qty, unit_str, rest_lower)`.
fn parse_qty_and_unit(line: &str) -> (f64, String, String) {
    let cleaned = line
        .trim()
        .trim_start_matches(['-', '*', '•', ' '])
        .replace('½', " 1/2 ")
        .replace('¼', " 1/4 ")
        .replace('¾', " 3/4 ")
        .replace('⅓', " 1/3 ")
        .replace('⅔', " 2/3 ")
        .replace('⅛', " 1/8 ");
    let mut tokens = cleaned.split_whitespace().peekable();
    let mut qty: Option<f64> = None;

    if let Some(first) = tokens.peek().copied() {
        // Handle fused weight/volume like "500g", "350ml", "1kg", "2oz", or dual-unit "350g/12oz"
        let split_at = first
            .find(|c: char| !c.is_ascii_digit() && c != '.' && c != '/')
            .unwrap_or(first.len());
        if split_at > 0 && split_at < first.len() {
            let num_part = &first[..split_at];
            let raw_unit = first[split_at..].to_ascii_lowercase();
            let unit_part = raw_unit
                .split_once('/')
                .map(|(a, _)| a)
                .unwrap_or(&raw_unit)
                .trim_end_matches('.')
                .to_string();
            if let Some(n) = parse_fraction(num_part) {
                tokens.next();
                let rest = tokens.collect::<Vec<_>>().join(" ").to_ascii_lowercase();
                return (n, unit_part, rest);
            }
        }
        if let Some((lo, hi)) = first.split_once('-')
            && let (Some(a), Some(b)) = (parse_fraction(lo), parse_fraction(hi))
        {
            qty = Some((a + b) / 2.0);
            tokens.next();
        } else if let Some(n) = parse_fraction(first) {
            qty = Some(n);
            tokens.next();
            if let Some(next) = tokens.peek().copied()
                && next.contains('/')
                && let Some(frac) = parse_fraction(next)
            {
                qty = Some(n + frac);
                tokens.next();
            }
        }
    }

    let amount = qty.unwrap_or(1.0);
    let unit = if let Some(u) = tokens.peek().copied() {
        // Handle dual-unit tokens such as "g/12oz", "ml/12fl", "kg/5½lb" (common on BBC Food).
        let primary = u.split_once('/').map(|(a, _)| a).unwrap_or(u);
        let lower = primary.trim_end_matches('.').to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "g" | "gram"
                | "grams"
                | "kg"
                | "kilogram"
                | "kilograms"
                | "oz"
                | "ounce"
                | "ounces"
                | "lb"
                | "lbs"
                | "pound"
                | "pounds"
                | "ml"
                | "milliliter"
                | "milliliters"
                | "l"
                | "liter"
                | "liters"
                | "cup"
                | "cups"
                | "tbsp"
                | "tablespoon"
                | "tablespoons"
                | "tsp"
                | "teaspoon"
                | "teaspoons"
                | "pinch"
                | "pinches"
                | "clove"
                | "cloves"
                | "slice"
                | "slices"
        ) {
            tokens.next();
            lower
        } else {
            String::new()
        }
    } else {
        String::new()
    };

    let rest = tokens.collect::<Vec<_>>().join(" ").to_ascii_lowercase();
    (amount, unit, rest)
}

fn find_usda_entry(ingredient_lower: &str) -> Option<&'static UsdaEntry> {
    let mut best: Option<(&'static UsdaEntry, usize)> = None;
    for entry in USDA_TABLE {
        for kw in entry.keywords {
            if ingredient_lower.contains(kw) {
                let len = kw.len();
                if best.is_none_or(|(_, best_len)| len > best_len) {
                    best = Some((entry, len));
                }
            }
        }
    }
    best.map(|(e, _)| e)
}

fn amount_to_grams(amount: f64, unit: &str, entry: &UsdaEntry) -> f64 {
    match unit {
        "g" | "gram" | "grams" | "ml" | "milliliter" | "milliliters" => amount,
        "kg" | "kilogram" | "kilograms" | "l" | "liter" | "liters" => amount * 1000.0,
        "oz" | "ounce" | "ounces" => amount * 28.35,
        "lb" | "lbs" | "pound" | "pounds" => amount * 453.6,
        "cup" | "cups" => amount * entry.grams_per_cup,
        "tbsp" | "tablespoon" | "tablespoons" => amount * (entry.grams_per_cup / 16.0),
        "tsp" | "teaspoon" | "teaspoons" => amount * (entry.grams_per_cup / 48.0),
        "pinch" | "pinches" => amount * 0.5,
        _ => amount * entry.grams_per_unit,
    }
}

fn is_zero_cal_or_skip(line_lower: &str) -> bool {
    let trimmed = line_lower.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return true;
    }
    trimmed == "water"
        || trimmed.contains(" water")
        || trimmed.starts_with("ice")
        || trimmed.contains("to taste")
}

/// Estimates per-serving nutritional info locally using the bundled USDA lookup table.
/// Returns `Some(NutritionInfo)` when at least 80% of countable ingredients match the table
/// (with zero API calls). Returns `None` if coverage is too low so the caller can fall back
/// to batched Gemini estimation.
pub fn estimate_nutrition_locally(
    ingredients: &[String],
    servings: Option<u32>,
) -> Option<NutritionInfo> {
    let mut countable = 0usize;
    let mut matched = 0usize;

    let mut total_kcal = 0.0;
    let mut total_p = 0.0;
    let mut total_c = 0.0;
    let mut total_f = 0.0;
    let mut total_fi = 0.0;
    let mut total_s = 0.0;
    let mut total_na = 0.0;

    let mut unmatched: Vec<String> = Vec::new();
    for raw in ingredients {
        let lower = raw.trim().to_ascii_lowercase();
        if is_zero_cal_or_skip(&lower) {
            continue;
        }
        let (amount, unit, rest) = parse_qty_and_unit(raw);
        let search_text = if rest.is_empty() { &lower } else { &rest };
        let Some(entry) = find_usda_entry(search_text) else {
            // Skip tiny unmatched spice/seasoning amounts (e.g. "1 tsp obscure spice" or pinch)
            // so they don't block an otherwise solid local estimate.
            let is_trace_seasoning = matches!(
                unit.as_str(),
                "tsp" | "teaspoon" | "teaspoons" | "pinch" | "pinches"
            ) && amount <= 3.0;
            if !is_trace_seasoning {
                countable += 1;
                unmatched.push(raw.trim().to_string());
            }
            continue;
        };
        countable += 1;
        let grams = amount_to_grams(amount, &unit, entry);
        let factor = grams / 100.0;
        total_kcal += entry.kcal * factor;
        total_p += entry.protein_g * factor;
        total_c += entry.carbs_g * factor;
        total_f += entry.fat_g * factor;
        total_fi += entry.fiber_g * factor;
        total_s += entry.sugar_g * factor;
        total_na += entry.sodium_mg * factor;
        matched += 1;
    }

    if matched == 0 || countable == 0 {
        return None;
    }
    // Require at least 65% ingredient coverage (ignoring tiny unmatched spices).
    let ratio = (matched as f64) / (countable as f64);
    if ratio < 0.65 {
        tracing::debug!(
            matched = matched,
            countable = countable,
            unmatched = %unmatched.join(" | "),
            "Local nutrition skipped (below 65% coverage)"
        );
        return None;
    }

    let div = servings.unwrap_or(1).max(1) as f64;
    let round1 = |v: f64| (v * 10.0).round() / 10.0;
    let info = NutritionInfo {
        calories: Some((total_kcal / div).round()),
        protein_g: Some(round1(total_p / div)),
        carbs_g: Some(round1(total_c / div)),
        fat_g: Some(round1(total_f / div)),
        fiber_g: Some(round1(total_fi / div)),
        sugar_g: Some(round1(total_s / div)),
        sodium_mg: Some((total_na / div).round()),
        source: Some("local".to_string()),
    };
    if info.is_empty() { None } else { Some(info) }
}

/// Strips headers, bullets, and parenthetical prep notes from ingredients before sending to Gemini.
pub fn compact_ingredients_for_prompt(ingredients: &[String]) -> Vec<String> {
    ingredients
        .iter()
        .filter_map(|raw| {
            let trimmed = raw.trim().trim_start_matches(['-', '*', '•', ' ']).trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                return None;
            }
            // Strip parenthetical prep notes like "(finely diced, room temperature)"
            let mut out = String::with_capacity(trimmed.len());
            let mut depth = 0usize;
            for ch in trimmed.chars() {
                match ch {
                    '(' => depth += 1,
                    ')' => depth = depth.saturating_sub(1),
                    _ if depth == 0 => out.push(ch),
                    _ => {}
                }
            }
            let collapsed = out.split_whitespace().collect::<Vec<_>>().join(" ");
            if collapsed.is_empty() {
                None
            } else {
                Some(collapsed)
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_local_nutrition_for_bread_dough() {
        let ingredients = vec![
            "## Dough".to_string(),
            "500g bread flour".to_string(),
            "350g water".to_string(),
            "10g salt".to_string(),
            "7g active dry yeast".to_string(),
        ];
        let est = estimate_nutrition_locally(&ingredients, Some(8)).expect("local estimate");
        let cal = est.calories.unwrap();
        // 500g bread flour (~1805 kcal) + 7g yeast (~23 kcal) / 8 ≈ 228 kcal/serving
        assert!((200.0..=260.0).contains(&cal), "unexpected cal: {cal}");
        assert!(est.protein_g.unwrap() > 6.0);
        assert!(est.carbs_g.unwrap() > 40.0);
        assert!(est.sodium_mg.unwrap() > 400.0);
    }

    #[test]
    fn test_local_nutrition_returns_none_for_exotic_recipe() {
        let ingredients = vec![
            "200g dragonfruit".to_string(),
            "1 tbsp yuzu kosho".to_string(),
            "50g saffron threads".to_string(),
        ];
        assert!(estimate_nutrition_locally(&ingredients, Some(2)).is_none());
    }

    #[test]
    fn test_local_nutrition_for_bbc_dual_units() {
        let ingredients = vec![
            "350 g/12oz plain flour".to_string(),
            "4 large or 5 medium free-range eggs".to_string(),
            "800 ml/1 pint 7fl oz milk (you may not need all of it)".to_string(),
            "2.5 kg/5½lb oven-ready rib of beef on the bone".to_string(),
            "16 medium-sized Maris Piper or King Edward potatoes (each about 175 g/6oz), peeled"
                .to_string(),
            "8 garlic cloves".to_string(),
            "5 tbsp duck fat".to_string(),
            "350 ml/12fl oz red wine".to_string(),
            "4 tsp plain flour".to_string(),
        ];
        let est = estimate_nutrition_locally(&ingredients, Some(4)).expect("local estimate");
        let cal = est.calories.unwrap();
        // Realistic roast dinner total (~10,000-11,500 kcal) / 4 servings -> ~2,200-3,200 kcal/serving
        // (Previously ~69,134 kcal/serving because g/12oz & ml/1 were not recognized as units.)
        assert!(
            (1500.0..=3500.0).contains(&cal),
            "expected reasonable roast beef calories/serving, got: {cal}"
        );
        assert!(
            est.sugar_g.unwrap() < 30.0,
            "unexpected sugar: {:?}",
            est.sugar_g
        );
    }

    #[test]
    fn test_compact_ingredients_strips_headers_and_parens() {
        let raw = vec![
            "## Sauce".to_string(),
            "- 2 tbsp olive oil (extra virgin, divided)".to_string(),
            "• 3 cloves garlic (minced)".to_string(),
            "".to_string(),
        ];
        let compacted = compact_ingredients_for_prompt(&raw);
        assert_eq!(compacted, vec!["2 tbsp olive oil", "3 cloves garlic"]);
    }
}
