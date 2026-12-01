import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.49.4";

// Comptes de l'appli Agence mobile Pro.
// action "inscription" : nouveau propriétaire + premier point (sans connexion).
// action "admin_creer_client" : l'administrateur (fournisseur) crée un compte client avec un mot de passe provisoire.
// action "admin_supprimer_client" : l'administrateur supprime un client (ses points, ses agents, son abonnement).
//   Le compte de connexion n'est supprimé que s'il n'a plus rien dans Commerce Pro (comptes partagés entre les deux applis).
// actions "creer_agent", "mot_de_passe", "activer", "supprimer_agent" : réservées au propriétaire du point (jeton requis).

const DOMAINE_AGENT = "agents.example.com";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const rep = (corps: unknown, status = 200) =>
  new Response(JSON.stringify(corps), { status, headers: { ...cors, "Content-Type": "application/json" } });
const erreur = (message: string, status = 400) => rep({ erreur: message }, status);

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const texte = (v: unknown, max = 80) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const identOk = (s: string) => /^[a-z0-9][a-z0-9._-]{2,31}$/.test(s);
const emailOk = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);
// Mot de passe provisoire lisible (sans 0/O, 1/l/i)
const motProvisoire = () => {
  const a = "abcdefghjkmnpqrstuvwxyz23456789";
  const b = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(b, (x) => a[x % a.length]).join("");
};
// Supprime un compte de connexion seulement s'il n'a plus rien dans aucune des deux applis.
async function supprimerSiVide(id: string): Promise<boolean> {
  const liens: [string, string][] = [["am_admins", "user_id"], ["am_agences", "proprietaire"], ["am_membres", "user_id"], ["cp_commerces", "proprietaire"], ["cp_membres", "user_id"]];
  for (const [t, c] of liens) {
    const { count, error } = await admin.from(t).select(c, { count: "exact", head: true }).eq(c, id);
    if (error || (count ?? 0) > 0) return false;
  }
  const { error } = await admin.auth.admin.deleteUser(id);
  return !error;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return erreur("Méthode non autorisée", 405);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return erreur("Requête illisible"); }
  const action = texte(b.action, 30);

  if (action === "inscription") {
    const nom = texte(b.nom), email = texte(b.email, 120).toLowerCase(), mdp = typeof b.motdepasse === "string" ? b.motdepasse : "";
    const agence = texte(b.agence) || "Mon agence";
    if (!nom || !emailOk(email)) return erreur("Nom et adresse e-mail valides obligatoires");
    if (email.endsWith("@" + DOMAINE_AGENT)) return erreur("Adresse e-mail non autorisée");
    if (mdp.length < 8) return erreur("Le mot de passe doit avoir au moins 8 caractères");
    const { data: u, error: e1 } = await admin.auth.admin.createUser({ email, password: mdp, email_confirm: true, user_metadata: { nom, app: "agence-mobile" } });
    if (e1 || !u.user) return erreur(/already|exist|registered/i.test(e1?.message ?? "") ? "Cette adresse e-mail a déjà un compte" : "Création du compte impossible");
    const { data: a, error: e2 } = await admin.from("am_agences").insert({ nom: agence, proprietaire: u.user.id }).select("id").single();
    if (e2 || !a) { await admin.auth.admin.deleteUser(u.user.id); return erreur("Création du point impossible", 500); }
    await admin.from("am_membres").update({ nom }).eq("user_id", u.user.id).eq("agence_id", a.id);
    return rep({ ok: true });
  }

  // Les autres actions demandent une connexion : vérifier le jeton
  const jeton = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jeton) return erreur("Connexion requise", 401);
  const { data: moi, error: eu } = await admin.auth.getUser(jeton);
  if (eu || !moi.user) return erreur("Connexion requise", 401);

  if (action === "admin_creer_client") {
    const { data: ad } = await admin.from("am_admins").select("user_id").eq("user_id", moi.user.id).maybeSingle();
    if (!ad) return erreur("Réservé à l'administrateur", 403);
    const nom = texte(b.nom), email = texte(b.email, 120).toLowerCase(), agence = texte(b.agence) || "Mon agence";
    const tel = texte(b.tel, 30).replace(/\D/g, "");
    if (!nom || !emailOk(email)) return erreur("Nom et adresse e-mail valides obligatoires");
    if (email.endsWith("@" + DOMAINE_AGENT)) return erreur("Adresse e-mail non autorisée");
    const mdp = motProvisoire();
    const { data: u, error: e1 } = await admin.auth.admin.createUser({ email, password: mdp, email_confirm: true,
      user_metadata: { nom, app: "agence-mobile", doit_changer: true, cree_par: moi.user.id } });
    if (e1 || !u.user) return erreur(/already|exist|registered/i.test(e1?.message ?? "") ? "Cette adresse e-mail a déjà un compte" : "Création du compte impossible");
    const whatsapp = tel ? (tel.length === 10 ? "225" + tel : tel) : null;
    const { data: a, error: e2 } = await admin.from("am_agences").insert({ nom: agence, proprietaire: u.user.id, whatsapp }).select("id").single();
    if (e2 || !a) { await admin.auth.admin.deleteUser(u.user.id); return erreur("Création du point impossible", 500); }
    await admin.from("am_membres").update({ nom }).eq("user_id", u.user.id).eq("agence_id", a.id);
    const { data: ab } = await admin.from("am_abonnements").select("fin").eq("proprietaire", u.user.id).maybeSingle();
    return rep({ ok: true, email, motdepasse: mdp, fin: ab?.fin ?? null, whatsapp });
  }

  if (action === "admin_supprimer_client") {
    const { data: ad } = await admin.from("am_admins").select("user_id").eq("user_id", moi.user.id).maybeSingle();
    if (!ad) return erreur("Réservé à l'administrateur", 403);
    const p = texte(b.proprietaire, 40);
    if (!p) return erreur("Client manquant");
    if (p === moi.user.id) return erreur("Vous ne pouvez pas supprimer votre propre compte");
    const { data: estAdmin } = await admin.from("am_admins").select("user_id").eq("user_id", p).maybeSingle();
    if (estAdmin) return erreur("Impossible de supprimer un compte administrateur");
    const { data: ags, error: ea } = await admin.from("am_agences").select("id").eq("proprietaire", p);
    if (ea) return erreur("Lecture impossible", 500);
    const ids = (ags ?? []).map((x) => x.id);
    const { data: abo } = await admin.from("am_abonnements").select("proprietaire").eq("proprietaire", p).maybeSingle();
    if (!ids.length && !abo) return erreur("Client introuvable dans Agence mobile Pro", 404);
    let agents: string[] = [];
    if (ids.length) {
      const { data: ms } = await admin.from("am_membres").select("user_id").in("agence_id", ids).neq("user_id", p);
      agents = [...new Set((ms ?? []).map((x) => x.user_id))];
      // Tables à contrainte RESTRICT d'abord, puis les opérations, puis les points (le reste suit en cascade)
      for (const t of ["am_ventes", "am_remboursements", "am_operations"]) {
        const { error } = await admin.from(t).delete().in("agence_id", ids);
        if (error) return erreur("Suppression impossible (" + t + ")", 500);
      }
      const { error: eg } = await admin.from("am_agences").delete().eq("proprietaire", p);
      if (eg) return erreur("Suppression des points impossible", 500);
    }
    if (agents.length) await admin.from("am_operations").delete().in("agent_id", agents);
    await admin.from("am_paiements").delete().eq("proprietaire", p);
    await admin.from("am_abonnements").delete().eq("proprietaire", p);
    let agentsSupprimes = 0;
    for (const a of agents) if (await supprimerSiVide(a)) agentsSupprimes++;
    const compte = await supprimerSiVide(p);
    return rep({ ok: true, points: ids.length, agents: agentsSupprimes, compte_supprime: compte });
  }

  // Actions du propriétaire
  const agenceId = texte(b.agence_id, 40);
  const { data: pm } = await admin.from("am_membres").select("role").eq("user_id", moi.user.id).eq("agence_id", agenceId).eq("role", "proprietaire").eq("actif", true).maybeSingle();
  if (!pm) return erreur("Réservé au propriétaire du point", 403);

  if (action === "creer_agent") {
    const nom = texte(b.nom), ident = texte(b.identifiant, 32).toLowerCase(), mdp = typeof b.motdepasse === "string" ? b.motdepasse : "";
    if (!nom) return erreur("Nom de l'agent obligatoire");
    if (!identOk(ident)) return erreur("Identifiant : 3 à 32 caractères, lettres minuscules, chiffres, point ou tiret");
    if (mdp.length < 6) return erreur("Le code d'accès doit avoir au moins 6 caractères");
    const { data: u, error } = await admin.auth.admin.createUser({ email: `${ident}@${DOMAINE_AGENT}`, password: mdp, email_confirm: true, user_metadata: { nom, app: "agence-mobile", agent: true } });
    if (error || !u.user) return erreur(/already|exist|registered/i.test(error?.message ?? "") ? "Cet identifiant est déjà pris, choisissez-en un autre" : "Création de l'agent impossible : " + (error?.message ?? ""));
    const { error: e2 } = await admin.from("am_membres").insert({ user_id: u.user.id, agence_id: agenceId, nom, identifiant: ident, role: "agent" });
    if (e2) { await admin.auth.admin.deleteUser(u.user.id); return erreur("Ajout de l'agent impossible", 500); }
    return rep({ ok: true });
  }

  const cible = texte(b.user_id, 40);
  const { data: am } = await admin.from("am_membres").select("user_id").eq("user_id", cible).eq("agence_id", agenceId).eq("role", "agent").maybeSingle();
  if (!am) return erreur("Agent introuvable dans ce point", 404);

  if (action === "mot_de_passe") {
    const mdp = typeof b.motdepasse === "string" ? b.motdepasse : "";
    if (mdp.length < 6) return erreur("Le code d'accès doit avoir au moins 6 caractères");
    const { error } = await admin.auth.admin.updateUserById(cible, { password: mdp });
    return error ? erreur("Changement impossible", 500) : rep({ ok: true });
  }
  if (action === "supprimer_agent") {
    // L'agent quitte le point : plus de connexion, identifiant libéré, historique (opérations, points du soir) conservé.
    const { error: ed } = await admin.from("am_membres").delete().eq("user_id", cible).eq("agence_id", agenceId).eq("role", "agent");
    if (ed) return erreur("Suppression de l'agent impossible", 500);
    const { count: autres } = await admin.from("am_membres").select("user_id", { count: "exact", head: true }).eq("user_id", cible);
    if ((autres ?? 0) > 0) return rep({ ok: true, compte_supprime: false }); // encore agent d'un autre point
    const { count: nops } = await admin.from("am_operations").select("id", { count: "exact", head: true }).eq("agent_id", cible);
    if ((nops ?? 0) === 0 && await supprimerSiVide(cible)) return rep({ ok: true, compte_supprime: true });
    // A déjà saisi des opérations : on garde le compte pour l'historique, bloqué, avec un e-mail qui libère l'identifiant.
    const { error: eb } = await admin.auth.admin.updateUserById(cible, { email: `supprime-${cible}@${DOMAINE_AGENT}`, ban_duration: "876000h" });
    return eb ? erreur("Agent retiré du point, mais blocage du compte impossible", 500) : rep({ ok: true, compte_supprime: false });
  }
  if (action === "activer") {
    const actif = b.actif === true;
    await admin.from("am_membres").update({ actif }).eq("user_id", cible).eq("agence_id", agenceId);
    const { error } = await admin.auth.admin.updateUserById(cible, { ban_duration: actif ? "none" : "876000h" });
    return error ? erreur("Changement impossible", 500) : rep({ ok: true });
  }
  return erreur("Action inconnue");
});
