use serde::{Deserialize, Serialize};

fn default_true() -> bool {
    true
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct RecipeIngredient {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub recipe_id: Option<String>,
    pub raw_text: String,
    pub amount: Option<f64>,
    pub unit: Option<String>,
    pub name: String,
    pub is_header: bool,
    #[serde(default)]
    pub sort_order: i32,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct RecipeStep {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub recipe_id: Option<String>,
    pub step_number: i32,
    pub instruction: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Default)]
pub struct NutritionInfo {
    #[serde(default)]
    pub calories: Option<f64>,
    #[serde(default)]
    pub protein_g: Option<f64>,
    #[serde(default)]
    pub carbs_g: Option<f64>,
    #[serde(default)]
    pub fat_g: Option<f64>,
    #[serde(default)]
    pub fiber_g: Option<f64>,
    #[serde(default)]
    pub sugar_g: Option<f64>,
    #[serde(default)]
    pub sodium_mg: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

impl NutritionInfo {
    pub fn is_empty(&self) -> bool {
        self.calories.is_none()
            && self.protein_g.is_none()
            && self.carbs_g.is_none()
            && self.fat_g.is_none()
            && self.fiber_g.is_none()
            && self.sugar_g.is_none()
            && self.sodium_mg.is_none()
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct Recipe {
    #[serde(default)]
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub image: Option<String>,
    pub source_url: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub servings: Option<u32>,
    pub prep_time: Option<String>,
    pub cook_time: Option<String>,
    #[serde(default)]
    pub ingredients: Vec<String>,
    #[serde(default)]
    pub markdown: String,
    #[serde(skip)]
    pub html: Option<String>,
    pub combustion_csv: Option<String>,
    #[serde(default)]
    pub video_url: Option<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub owner_id: String,
    #[serde(default = "default_true")]
    pub is_public: bool,
    #[serde(default)]
    pub owner_email: Option<String>,
    #[serde(default)]
    pub nutrition: Option<NutritionInfo>,
    #[serde(default)]
    pub desired_cook_temp_c: Option<f64>,
    #[serde(default)]
    pub pull_temp_c: Option<f64>,
    #[serde(default)]
    pub structured_ingredients: Vec<RecipeIngredient>,
    #[serde(default)]
    pub steps: Vec<RecipeStep>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct User {
    pub id: String,
    pub email: String,
    pub password_hash: String,
    pub created_at: String,
    #[serde(default)]
    pub is_admin: bool,
}

#[allow(dead_code)]
impl Recipe {
    pub fn is_owned_by(&self, user_id: &Option<String>) -> bool {
        if let Some(uid) = user_id {
            &self.owner_id == uid
        } else {
            false
        }
    }
    pub fn has_tag(&self, tag: &str) -> bool {
        self.tags
            .iter()
            .any(|t| t.to_lowercase() == tag.to_lowercase())
    }

    pub fn leaven_info(&self) -> (bool, &'static str) {
        let yeast_regex = regex::Regex::new(r"(?i)\byeast\b").unwrap();
        let starter_regex =
            regex::Regex::new(r"(?i)\b(sourdough starter|levain|starter culture)\b").unwrap();

        let mut found_starter = false;
        let mut found_yeast = false;

        for ing in &self.ingredients {
            if crate::conversions::is_ingredient_header(ing) {
                continue;
            }
            let lower = ing.to_lowercase();
            if lower.contains("nutritional") {
                continue;
            }
            if starter_regex.is_match(ing) {
                found_starter = true;
            }
            if yeast_regex.is_match(ing) {
                found_yeast = true;
            }
        }

        if found_starter {
            (true, "starter")
        } else if found_yeast {
            (true, "yeast")
        } else {
            (false, "none")
        }
    }

    pub fn youtube_id(&self) -> Option<String> {
        let extract = |url: &str| -> Option<String> {
            let trimmed = url.trim();
            if trimmed.len() == 11
                && trimmed
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            {
                return Some(trimmed.to_string());
            }
            let re = regex::Regex::new(
                r"(?i)(?:^|//)(?:(?:www|m|music)\.)?(?:youtu\.be/|youtube(?:-nocookie)?\.com/(?:watch\?(?:[^#]*&)?v=|embed/|shorts/|live/|v/))([0-9A-Za-z_-]{11})(?:[?&#/]|$)",
            )
            .ok()?;
            re.captures(trimmed)
                .and_then(|caps| caps.get(1))
                .map(|m| m.as_str().to_string())
        };

        if let Some(url) = &self.video_url
            && let Some(id) = extract(url)
        {
            return Some(id);
        }

        if let Some(url) = &self.source_url
            && (url.to_lowercase().contains("youtube.com")
                || url.to_lowercase().contains("youtu.be"))
            && let Some(id) = extract(url)
        {
            return Some(id);
        }

        None
    }

    pub fn has_video(&self) -> bool {
        self.youtube_id().is_some()
    }

    pub fn has_combustion(&self) -> bool {
        self.combustion_csv
            .as_ref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
    }

    pub fn hydration(&self) -> Option<f64> {
        let totals = crate::conversions::calculate_totals(&self.ingredients, 1.0);
        if totals.total_flour > 0.0 {
            Some(totals.total_water / totals.total_flour)
        } else {
            None
        }
    }
}

// Minimal representations for extracting LD+JSON Recipe data
#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct LdRecipe {
    pub name: String,
    pub description: Option<String>,
    pub image: Option<serde_json::Value>,
    #[serde(alias = "recipeIngredient")]
    pub recipe_ingredient: Vec<String>,
    #[serde(alias = "recipeInstructions")]
    pub recipe_instructions: Option<serde_json::Value>,
    #[serde(alias = "recipeYield")]
    pub recipe_yield: Option<serde_json::Value>,
    #[serde(alias = "prepTime")]
    pub prep_time: Option<String>,
    #[serde(alias = "cookTime")]
    pub cook_time: Option<String>,
    #[serde(default)]
    pub nutrition: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize, Default)]
pub struct PaprikaRecipe {
    #[serde(default)]
    pub name: String,
    pub description: Option<String>,
    pub ingredients: Option<String>,
    pub directions: Option<String>,
    pub servings: Option<String>,
    pub source_url: Option<String>,
    pub photo_url: Option<String>,
    pub photo_data: Option<String>,
    pub photo_large: Option<String>,
    #[serde(default)]
    pub categories: Vec<String>,
    pub prep_time: Option<String>,
    pub cook_time: Option<String>,
    #[serde(default)]
    pub nutritional_info: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PlannedMeal {
    pub recipe_id: String,
    pub checked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub day_of_week: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct ShoppingItem {
    pub name: String,
    pub checked: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct UserPasskey {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub passkey_json: String,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct UserApiToken {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub token_prefix: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct UserRecipeNote {
    pub recipe_id: String,
    pub notes: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct UserDataExport {
    pub exported_at: String,
    pub user_id: String,
    pub email: Option<String>,
    pub recipes: Vec<Recipe>,
    pub favorites: Vec<String>,
    pub shopping_list: Vec<ShoppingItem>,
    pub meal_plan: Vec<PlannedMeal>,
    pub recipe_notes: Vec<UserRecipeNote>,
    pub cook_logs: Vec<crate::storage::RecentCookLogEntry>,
    pub cook_stats: crate::storage::UserCookStats,
    pub preferences: crate::storage::UserPreferences,
    pub collections: Vec<crate::storage::RecipeCollection>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_youtube_id_extraction() {
        let mut recipe = Recipe::default();
        assert_eq!(recipe.youtube_id(), None);
        assert!(!recipe.has_video());

        // Watch URL
        recipe.video_url = Some("https://www.youtube.com/watch?v=41Kt91N4K34".to_string());
        assert_eq!(recipe.youtube_id(), Some("41Kt91N4K34".to_string()));
        assert!(recipe.has_video());

        // With extra query parameters
        recipe.video_url =
            Some("https://www.youtube.com/watch?v=41Kt91N4K34&t=120s&feature=share".to_string());
        assert_eq!(recipe.youtube_id(), Some("41Kt91N4K34".to_string()));

        // Short youtu.be URL
        recipe.video_url = Some("https://youtu.be/41Kt91N4K34".to_string());
        assert_eq!(recipe.youtube_id(), Some("41Kt91N4K34".to_string()));

        // Embed URL
        recipe.video_url = Some("https://www.youtube.com/embed/41Kt91N4K34".to_string());
        assert_eq!(recipe.youtube_id(), Some("41Kt91N4K34".to_string()));

        // Shorts URL
        recipe.video_url = Some("https://www.youtube.com/shorts/41Kt91N4K34".to_string());
        assert_eq!(recipe.youtube_id(), Some("41Kt91N4K34".to_string()));

        // Raw 11-char ID
        recipe.video_url = Some("41Kt91N4K34".to_string());
        assert_eq!(recipe.youtube_id(), Some("41Kt91N4K34".to_string()));

        // Fallback to source_url if video_url is None
        recipe.video_url = None;
        recipe.source_url = Some("https://www.youtube.com/watch?v=41Kt91N4K34".to_string());
        assert_eq!(recipe.youtube_id(), Some("41Kt91N4K34".to_string()));
        assert!(recipe.has_video());

        // Non-youtube source_url does not trigger youtube_id
        recipe.source_url = Some("https://example.com/recipe/delicious-pie".to_string());
        assert_eq!(recipe.youtube_id(), None);
        assert!(!recipe.has_video());
    }

    #[test]
    fn test_recipe_helpers_and_defaults() {
        let mut recipe = Recipe::default();
        assert!(!recipe.has_video());
        assert!(!recipe.has_combustion());

        recipe.combustion_csv = Some("data/uploads/probe.csv".to_string());
        assert!(recipe.has_combustion());

        recipe.combustion_csv = Some("   ".to_string());
        assert!(!recipe.has_combustion());
        assert!(NutritionInfo::default().is_empty());
        assert!(
            !NutritionInfo {
                calories: Some(250.0),
                ..Default::default()
            }
            .is_empty()
        );
        assert!(default_true());
    }

    #[test]
    fn test_recipe_ownership_tags_leaven_and_hydration() {
        let mut recipe = Recipe {
            owner_id: "user-1".to_string(),
            tags: vec!["Bread".to_string(), "Dinner".to_string()],
            ingredients: vec![
                "## Dough".to_string(),
                "500g bread flour".to_string(),
                "350g water".to_string(),
                "10g salt".to_string(),
                "2 tbsp nutritional yeast".to_string(),
            ],
            ..Default::default()
        };

        assert!(recipe.is_owned_by(&Some("user-1".to_string())));
        assert!(!recipe.is_owned_by(&Some("user-2".to_string())));
        assert!(!recipe.is_owned_by(&None));

        assert!(recipe.has_tag("bread"));
        assert!(recipe.has_tag("DINNER"));
        assert!(!recipe.has_tag("dessert"));

        // Nutritional yeast is ignored
        assert_eq!(recipe.leaven_info(), (false, "none"));

        recipe.ingredients.push("7g active dry yeast".to_string());
        assert_eq!(recipe.leaven_info(), (true, "yeast"));

        recipe
            .ingredients
            .push("100g sourdough starter".to_string());
        assert_eq!(recipe.leaven_info(), (true, "starter"));

        let hydration = recipe.hydration().expect("hydration should compute");
        assert!((hydration - 0.7).abs() < 0.05);

        let no_flour = Recipe {
            ingredients: vec!["2 chicken breasts".to_string()],
            ..Default::default()
        };
        assert!(no_flour.hydration().is_none());
    }
}
