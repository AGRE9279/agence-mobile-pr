# Agence mobile Pro — notes pour Claude

Appli de gestion pour points Mobile Money (Côte d'Ivoire / Afrique francophone). Interface et textes en **français**.

## Ce que c'est
- Appli web d'un seul fichier : `index.html` (HTML + CSS + JS, sans framework ni build).
- PWA : `manifest.webmanifest`, `sw.js` (cache `agence-pro-vN`, réseau d'abord ; incrémenter N à chaque changement).
- Bibliothèques locales : `supabase.js` (supabase-js 2.49.4 UMD), `xlsx.full.min.js` (SheetJS 0.18.5).
- En ligne : GitHub Pages, https://agre9279.github.io/agence-mobile-pr/ (dépôt AGRE9279/agence-mobile-pr, branche main, racine). Un push sur main met le site à jour.
- En local : `lancer.bat` (python -m http.server 8081).

## Serveur : Supabase, projet « agence-mobile-pro » (ref hpnunfiytwhwbipyihls, région eu-central-1)
- Config dans index.html : `SB_URL`, `SB_KEY` (clé publishable, publique par nature).
- Tables (schéma public) : `am_agences`, `am_membres` (rôle proprietaire|agent), `am_operations`, `am_jours` (ouverture, comptage, clôture).
- RLS partout ; fonctions d'aide security definer dans le schéma `am_priv` (am_est_membre, am_est_proprio, am_jour_clos).
- Triggers : `am_apres_agence` (le créateur devient propriétaire), `am_avant_operation` (remplit agent_id / agent_nom).
- Règles : un agent ne supprime que ses opérations d'une journée ouverte ; personne ne saisit sur une journée clôturée ; seul le propriétaire rouvre.
- Temps réel sur am_operations et am_jours.
- Edge function `am-comptes` (verify_jwt false, auth vérifiée dans le code) : actions inscription, creer_agent, mot_de_passe, activer, supprimer_agent (retire l'agent du point ; supprime son compte s'il n'a aucune opération, sinon le bloque et change son e-mail en `supprime-<id>@agents.example.com` pour libérer l'identifiant ; historique conservé). Source : `supabase/functions/am-comptes/index.ts`, à redéployer après chaque changement.
- Les agents se connectent avec un pseudo-e-mail `<identifiant>@agents.example.com`.
- Inscription publique Supabase non utilisée par l'appli (comptes créés par la fonction).

## Abonnements (migrations am_abonnements, am_abonnements_droits_lecture)
- Tables : `am_abonnements` (un par propriétaire : fin, formule essai|pro), `am_paiements` (historique), `am_admins` (fournisseur de l'appli, sans politique : accès par fonctions seulement).
- Essai de 7 jours (réglable : `am_reglages.essai_jours`) créé par le trigger `am_essai_abonnement` à la création d'un point.
- `am_priv.am_abo_ok(agence, jour)` : saisie permise si jour <= fin et aujourd'hui <= fin + 2 (délai pour la file hors ligne). Ajouté aux politiques d'insertion/suppression d'opérations et d'écriture des journées. Lecture et exports restent permis.
- RPC : `am_abo_statut(a)` (membres), `am_suis_admin()`, `am_admin_clients()`, `am_admin_prolonger(p, mois, montant, moyen, reference)` (admin ; prolonge depuis max(fin, aujourd'hui)).
- Côté appli : constante `ABO` (tarifs, `payerWa`, `payerNum`), bandeau d'alerte (rappel 5 jours avant), section « Mon abonnement » dans les réglages, onglet « Administration » visible des admins.
- Ajouter un admin : `insert into am_admins(user_id) select id from auth.users where email = '...'`.

## Espace fournisseur (migration am_espace_fournisseur)
- Un administrateur arrive toujours sur son espace fournisseur à la connexion (`modeF`, classe `body.fourn`). Menu : Tableau de bord, Clients (filtres et fiche), Paiements, Relances (messages WhatsApp ou e-mail déjà rédigés), Réglages de l'appli. Le bouton « Mode démo » bascule vers l'interface des clients (points DEMO), et un bouton permet de revenir.
- Classes CSS : `.cli` (interface client, cachée en mode fournisseur), `.adm` (visible seulement en mode fournisseur), `.admx` (bouton de retour, visible en mode démo).
- `am_reglages` (une seule ligne, id = 1) : prix_point, prix_reseau, seuil_reseau, essai_jours, payer_num, payer_wa. Lecture pour tous les connectés, écriture par `am_admin_reglages(jsonb)` seulement. `am_priv.am_tarif` et l'essai (`am_essai_abonnement`) lisent ces réglages ; l'appli aussi (`REG`, `R()`), avec la constante `ABO` en secours.
- `am_abonnements.suspendu` : bloque la saisie (`am_abo_ok`). Se règle avec `am_admin_suspendre(p, s)`. Renvoyé par `am_abo_statut`.
- RPC admin : `am_admin_fiches()` (clients, avec téléphone WhatsApp du point, dernière activité, tarif), `am_admin_paiements()`. Les anciennes `am_admin_clients()` et `am_admin_tarifs()` ne sont plus utilisées par l'appli.
- Confidentialité : l'espace fournisseur ne lit jamais les opérations ni les montants des caisses des clients, seulement la date de dernière activité.
- Créer un client : action `admin_creer_client` de la fonction `am-comptes` (version 2, réservée aux comptes de `am_admins`). Action `admin_supprimer_client` (version 3, admins seulement, refuse un compte admin) : efface les points du client (ventes/remboursements/opérations d'abord, puis am_agences en cascade), ses paiements et son abonnement, ses agents ; le compte auth n'est supprimé que s'il n'a plus rien dans les deux applis (`supprimerSiVide`, comptes partagés avec Commerce Pro). Bouton « 🗑️ Supprimer le client » dans la fiche (`.fDel`, confirmation en tapant SUPPRIMER). Source de la fonction gardée dans `supabase/functions/am-comptes/index.ts`.
- Elle crée le compte avec un mot de passe provisoire de 10 caractères, `user_metadata.doit_changer = true`, et le premier point (WhatsApp facultatif). À la connexion, `startApp` affiche l'écran `#vPw`, qui oblige à choisir un mot de passe (`sb.auth.updateUser`, puis `doit_changer` passe à false).

## Rapport admin WhatsApp (migration am_rapport_whatsapp)
- Tâche pg_cron `am-rapport-matin`, `0 7 * * *` (7 h Abidjan = UTC), qui appelle `am_priv.am_envoyer_rapport()`. Celle-ci envoie par pg_net un GET vers TextMeBot (`api.textmebot.com/send.php`).
- Texte : `am_priv.am_rapport_texte(date)`, aperçu sans envoi avec `select am_priv.am_rapport_texte(current_date)`. Contenu : suivi des clients seulement (jamais leurs caisses), plus un bilan de la semaine le lundi.
- Secrets Vault : `textmebot_apikey`, `rapport_destinataire` (+22595955803, format 8 chiffres exigé par TextMeBot).
- Réponses d'envoi : table `net._http_response`.
- TextMeBot est payant après l'essai (offre « 1 recipient » à 1 $/mois).
- Une tâche cloud Claude (trig_01VJE2RCdtPz5WwJX236L8tS) a été essayée puis désactivée : le proxy cloud bloque api.textmebot.com.

## Boutique : projet séparé, mis de côté
- Le module boutique (ventes, stock, crédits clients) a été retiré de cette appli à la demande de l'utilisateur : Agence mobile Pro reste **Mobile Money seulement**. Le code complet est conservé dans la branche Git `boutique` (commit 3a3fbdb). Il est destiné à devenir une appli séparée.
- Côté serveur, ce qui a été créé pour la boutique est resté en place et n'est pas utilisé par cette appli : colonnes `am_agences.momo` / `boutique`, tables `am_produits`, `am_clients`, `am_ventes`, `am_entrees`, `am_remboursements`, fonctions `am_priv.am_tarif` et `am_admin_tarifs()`.
- `am_abo_statut` renvoie aussi `tarif` : tant que tous les points sont Mobile Money, c'est le même calcul (5 000 F, 4 000 F dès 3 points) que celui de l'appli. Le rapport WhatsApp utilise `am_tarif`, ce qui donne le même résultat.

## Limite du connecteur Supabase dans cet éditeur
Les commandes destructives (DELETE, DROP) passées par execute_sql ou apply_migration sont refusées automatiquement (la confirmation n'est pas prise en charge). Préférer `create or replace` et de nouvelles fonctions. Pour supprimer des données, l'utilisateur doit passer par l'éditeur SQL de Supabase.

## Point du soir (mode rapide, écran d'accueil)
- Demande des clients : pas le temps de saisir chaque dépôt/retrait. Vue `point` (`#tPoint`), ouverte par défaut à la connexion ; la saisie détaillée (`caisse:*`) reste dans le menu comme « facultatif ».
- Aucune migration : tout est dans `am_jours`. `ouv` = soldes du matin {cash, f}, `compte` = espèces comptées, `fin` = {cash, f, mode:'rapide', apport, sortie, com}, `clos` = true à la validation.
- Soldes du matin : `ouv` de la journée s'il est rempli, sinon `fin` du dernier jour antérieur qui a un `fin` (variable `prev`, chargée dans `load`).
- Calcul (`calcPoint`) : différence = total soir − total matin − apports + sorties ; écart = différence − commissions si saisies. `verdict()` donne le texte (caisse juste / manque / excédent).
- Brouillon local `am-pt:<agence>:<date>` tant que le point n'est pas validé. Tableau du propriétaire, récapitulatif WhatsApp, Excel tous points et export période (feuille « Points du soir ») gèrent ce mode.

## Fonctionnement hors ligne
File d'attente `am-outbox` dans localStorage (UUID générés côté client), envoyée à l'événement `online` et toutes les 20 s.

## Autres fichiers
- `logo.png` (logo complet avec slogan, pour les documents) ; `icon-192.png` et `icon-512.png` : symbole seul, icône de l'appli et en-tête des écrans de connexion.
- `Guide-fournisseur.pdf` : manuel interne de l'administrateur (espace fournisseur). Source : `docs/guide-fournisseur.html`, à imprimer avec Edge : `msedge --headless=new --no-pdf-header-footer --print-to-pdf=Guide-fournisseur.pdf docs/guide-fournisseur.html`. Le mettre à jour quand l'espace fournisseur change.
- Documents téléchargeables : page « Documents à télécharger » de l'espace fournisseur (`admin:docs`, section `.a-docs`, liens à copier dans `#dLiens`) ; le guide des clients aussi depuis l'écran de connexion et le menu ☰ des clients (`#mGuide`).
- `Guide-utilisateurs.pdf` (mode d'emploi pour les clients : propriétaires et agents ; source : `docs/guide-utilisateurs.html`, à imprimer avec Edge comme le guide du fournisseur, à mettre à jour quand l'interface des clients change), `Fiche-presentation.pdf` (fiche commerciale), `LISEZ-MOI.txt`.
- Offre gratuite Supabase : 2 projets actifs max, pause après 7 jours d'inactivité.
