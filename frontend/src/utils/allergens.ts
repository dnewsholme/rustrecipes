import type { Recipe } from '../types';

export interface AllergenMatch {
  allergen: string;
  matchedTerms: string[];
  ingredients: string[];
  inDirections: boolean;
  inMeta: boolean;
}

const ALLERGEN_SYNONYMS: Record<string, string[]> = {
  dairy: [
    'milk',
    'butter',
    'cream',
    'cheese',
    'yogurt',
    'yoghurt',
    'whey',
    'casein',
    'lactose',
    'ghee',
    'mascarpone',
    'ricotta',
    'mozzarella',
    'parmesan',
    'cheddar',
    'brie',
    'feta',
    'kefir',
    'buttermilk',
    'sour cream',
    'cream cheese',
    'creme fraiche',
    'crème fraîche',
    'ice cream',
    'condensed milk',
    'evaporated milk',
  ],
  milk: ['milk', 'buttermilk', 'whey', 'casein', 'lactose', 'condensed milk', 'evaporated milk'],
  gluten: [
    'wheat',
    'barley',
    'rye',
    'spelt',
    'kamut',
    'semolina',
    'farina',
    'couscous',
    'bulgur',
    'seitan',
    'malt',
    'bread flour',
    'all-purpose flour',
    'plain flour',
    'self-raising flour',
    'self-rising flour',
    'wheat flour',
    'pastry flour',
    'cake flour',
    'soy sauce',
    'breadcrumbs',
    'bread crumbs',
    'panko',
  ],
  wheat: ['wheat', 'bread flour', 'all-purpose flour', 'plain flour', 'semolina', 'spelt', 'farina', 'couscous', 'bulgur', 'panko', 'breadcrumbs'],
  'tree nut': ['almond', 'walnut', 'pecan', 'cashew', 'pistachio', 'hazelnut', 'macadamia', 'brazil nut', 'pine nut', 'chestnut', 'praline', 'marzipan'],
  'tree nuts': ['almond', 'walnut', 'pecan', 'cashew', 'pistachio', 'hazelnut', 'macadamia', 'brazil nut', 'pine nut', 'chestnut', 'praline', 'marzipan'],
  nut: ['almond', 'walnut', 'pecan', 'cashew', 'pistachio', 'hazelnut', 'macadamia', 'brazil nut', 'pine nut', 'chestnut', 'peanut', 'praline', 'marzipan'],
  nuts: ['almond', 'walnut', 'pecan', 'cashew', 'pistachio', 'hazelnut', 'macadamia', 'brazil nut', 'pine nut', 'chestnut', 'peanut', 'praline', 'marzipan'],
  peanut: ['peanut', 'groundnut', 'arachis'],
  peanuts: ['peanut', 'groundnut', 'arachis'],
  egg: ['egg', 'egg yolk', 'egg white', 'mayonnaise', 'meringue', 'aioli'],
  eggs: ['egg', 'egg yolk', 'egg white', 'mayonnaise', 'meringue', 'aioli'],
  soy: ['soy', 'soya', 'tofu', 'tempeh', 'edamame', 'miso', 'tamari', 'soy sauce', 'shoyu'],
  shellfish: ['shrimp', 'prawn', 'crab', 'lobster', 'crayfish', 'crawfish', 'clam', 'mussel', 'oyster', 'scallop', 'squid', 'calamari', 'octopus'],
  fish: ['fish', 'salmon', 'tuna', 'cod', 'haddock', 'trout', 'sardine', 'anchovy', 'anchovies', 'mackerel', 'halibut', 'tilapia', 'sea bass', 'fish sauce', 'worcestershire'],
  sesame: ['sesame', 'tahini', 'halva', 'gomasio'],
  mustard: ['mustard', 'dijon'],
  celery: ['celery', 'celeriac'],
};

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function termRegex(term: string): RegExp {
  return new RegExp(`\\b${escapeRegex(term)}(?:s|es)?\\b`, 'i');
}

function expandAllergenTerms(rawAllergen: string): string[] {
  const key = rawAllergen.trim().toLowerCase();
  const base = [rawAllergen.trim()];
  const synonyms = ALLERGEN_SYNONYMS[key];
  if (!synonyms) return base;
  const seen = new Set<string>([key]);
  const out = [...base];
  for (const syn of synonyms) {
    const lower = syn.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(syn);
    }
  }
  return out;
}

export function findRecipeAllergens(
  recipe: Pick<Recipe, 'title' | 'description' | 'tags' | 'ingredients' | 'markdown'>,
  allergensCsv?: string | null
): AllergenMatch[] {
  const entries = (allergensCsv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) return [];

  const matches: AllergenMatch[] = [];

  for (const allergen of entries) {
    const terms = expandAllergenTerms(allergen);
    const regexes = terms.map((t) => ({ term: t, re: termRegex(t) }));

    const matchedTermSet = new Set<string>();
    const matchedIngredients: string[] = [];

    for (const ing of recipe.ingredients || []) {
      let hit = false;
      for (const { term, re } of regexes) {
        if (re.test(ing)) {
          matchedTermSet.add(term);
          hit = true;
        }
      }
      if (hit) matchedIngredients.push(ing);
    }

    let inDirections = false;
    const md = recipe.markdown || '';
    if (md) {
      for (const { term, re } of regexes) {
        if (re.test(md)) {
          matchedTermSet.add(term);
          inDirections = true;
        }
      }
    }

    let inMeta = false;
    const metaFields = [recipe.title || '', recipe.description || '', ...(recipe.tags || [])];
    for (const field of metaFields) {
      for (const { term, re } of regexes) {
        if (re.test(field)) {
          matchedTermSet.add(term);
          inMeta = true;
        }
      }
    }

    if (matchedIngredients.length > 0 || inDirections || inMeta) {
      matches.push({
        allergen,
        matchedTerms: Array.from(matchedTermSet),
        ingredients: matchedIngredients,
        inDirections,
        inMeta,
      });
    }
  }

  return matches;
}
