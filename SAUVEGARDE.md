# Sauvegarder et remettre en route Frigood

Le code est sur GitHub. Tout le reste (comptes, repas, frigos, sport, catalogue, réglages du serveur) tient dans un seul
fichier chiffré, à télécharger depuis le site.

## Faire une sauvegarde

1. Administration > Données > **Télécharger une sauvegarde** (compte admin).
2. Choisis un mot de passe pour le fichier (12 caractères minimum) et note-le ailleurs que dans le fichier.
   **Sans lui, la sauvegarde est illisible, et personne ne peut le retrouver.**
3. Range le fichier `frigood_AAAA-MM-JJ.zip.enc` ailleurs que sur Railway : PC, disque externe, Drive.

À faire une fois par semaine, et avant chaque mise en ligne importante. Garde plusieurs fichiers, pas seulement le dernier.

Le fichier contient les données de tous les comptes, les connexions Garmin et les clés du serveur : ne l'envoie à personne.

## Remettre une sauvegarde

La remise en place n'est proposée que sur un site neuf : elle ne peut pas écraser un site qui sert déjà.

### Cas 1 : des données ont été effacées ou abîmées, mais Railway marche

1. Dans le projet Railway : **+ New > Database > PostgreSQL**. L'ancienne base reste là, intacte.
2. Service de l'API > Variables : note la valeur actuelle de `DATABASE_URL`, puis remplace-la par celle de la nouvelle base
   (`${{NomDeLaNouvelleBase.DATABASE_URL}}`). Clique sur **Deploy**.
3. Ouvre le site et crée un compte avec ton adresse d'admin (celle de `ADMIN_EMAILS`).
4. Administration > Données > **Remettre une sauvegarde** : choisis le fichier et tape son mot de passe.
5. Les réglages affichés sont déjà en place : touche « C'est copié, me reconnecter » et connecte-toi avec ton compte habituel.

Pour revenir en arrière, remets l'ancienne valeur de `DATABASE_URL`. Ne supprime l'ancienne base qu'une fois tout vérifié.

### Cas 2 : tout est perdu, ou tu changes d'hébergeur

1. Nouveau projet, avec trois services :

   | Service | Source | Variables pour démarrer |
   |---|---|---|
   | Base | PostgreSQL | aucune |
   | API | ce dépôt, dossier racine | `DATABASE_URL` (celle de la base), `ADMIN_EMAILS` (ton adresse), `JWT_SECRET` (une longue suite au hasard), `CORS_ORIGINS` (l'adresse du site) |
   | Site | ce dépôt, dossier `frontend` | `VITE_API_URL` (l'adresse de l'API) |

   L'API écoute sur le port 8000 et le site sur 8080. Chacun a son `Dockerfile` et a besoin d'une adresse publique.
   Les tables se créent toutes seules au démarrage.
2. Ouvre le site et crée un compte avec ton adresse d'admin.
3. Administration > Données > **Remettre une sauvegarde**.
4. Copie les réglages affichés dans les variables de l'API (RAW Editor), sans toucher à `DATABASE_URL`.
   Si l'adresse du site a changé, garde le nouveau `CORS_ORIGINS`. Clique sur **Deploy**.
5. Connecte-toi avec ton compte habituel.
6. Si l'ancien site tourne encore, arrête son API : sinon les rappels partent en double.

Si l'adresse du site a changé, chacun doit réinstaller l'appli sur son téléphone et réactiver les notifications.

### Cas 3 : tout faire tourner sur un PC

1. Installe Docker Desktop, copie `.env.example` en `.env` et remplis-le.
2. Lance `docker compose up --build`, puis ouvre http://localhost:8080.
3. Continue comme au cas 1, à partir de l'étape 3.

## Ouvrir le fichier sans le site

Avec Git Bash (la commande demande le mot de passe) :

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in frigood_AAAA-MM-JJ.zip.enc -out sauvegarde.zip
```

Le zip contient `base.dump` (lisible avec `pg_restore`), `reglages.env` et `infos.json`. Efface-le après usage : il n'est plus chiffré.
