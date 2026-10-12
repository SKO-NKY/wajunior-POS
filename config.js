// Wa Junior POS — settings.
// Paste the two values from Supabase: Project Settings -> API (Project URL and the "anon public" key).
// The anon/public key is SAFE to put here: it is designed to be public, and the database
// security rules (schema.sql) are what protect your data.
// NEVER paste the "service_role" key anywhere in this folder.
window.WAJUNIOR_CONFIG = {
  SUPABASE_URL: "https://lppappmvuceoajutemkk.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_gnk4vU86gxBoUgcV6WJmDw_YvmVdiPR",

  STORE_NAME: "Wa Junior Store",
  STORE_PHONE: "0745090680",

  // Staff type a plain username (e.g. "mary"); the app turns it into mary@wajunior.shop behind the scenes.
  // Use the SAME ending when you create their accounts in Supabase.
  LOGIN_DOMAIN: "wajunior.shop",

  // Items at or below these amounts show up under "Low stock" on the Dashboard.
  LOW_STOCK: { kg: 20, pc: 3 }
};
