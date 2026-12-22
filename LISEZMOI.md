# Échecs

Relecture de parties chess.com avec Stockfish 18, pour téléphone. C'est un site statique sans étape de compilation : les fichiers servis sont le code source.

## Utiliser

- **+** colle la partie copiée dans chess.com (son PGN ou son lien) et lance l'analyse.
- Dans une partie, toucher une pièce puis une case pour essayer un autre coup : Stockfish le note comme ceux de la partie. **Revenir à la partie** ou le curseur ramènent à la partie.
- Le bouton en forme de courbe ouvre les **Tendances** : précision semaine après semaine, résultats par ouverture, pendule. **Analyser les autres** analyse d'un coup les parties qui ne le sont pas encore ; une partie ouverte passe avant.
- Sous une erreur, l'app dit pourquoi quand la suite de Stockfish le confirme (pièce en prise, fourchette, mat permis…). **D'où viennent tes erreurs**, dans Tendances, les compte par type et ouvre les exemples.
- **Explorer mon répertoire**, dans Tendances : l'arbre des coups joués, avec les résultats et l'endroit où la partie quitte la théorie.
- Les parties des sept derniers jours s'analysent toutes seules à l'ouverture. Pour couper : toucher le pseudo en haut.

## Mettre en ligne

L'installation et le mode hors ligne demandent une adresse en https.

- Depuis l'iPhone : `vercel.com/drop`, choisir le fichier zip.
- Depuis un ordinateur : glisser le zip ou le dossier sur `app.netlify.com/drop` ou `vercel.com/drop`.

`index.html` doit rester à la racine.

## Installer sur l'iPhone

1. Ouvrir l'adresse dans Safari.
2. Menu de la page, **Partager**, **Sur l'écran d'accueil**.
3. Laisser **Ouvrir comme app web** activé, puis **Ajouter**.

## Modifier

- `js/app.js` : écrans et gestes. `js/engine.js` : Stockfish. `js/chesscom.js` : parties. `js/store.js` : mémoire du téléphone.
- `js/trends.js` : calculs et graphiques des tendances.
- `js/why.js` : raisons des erreurs. `js/repertoire.js` : arbre des ouvertures.
- `js/game.js` : barème des coups. `js/tactics.js` : sacrifices (coups brillants). `js/book.js` : ouvertures connues (coups théoriques).
- Couleurs des catégories : en haut de `app.css`.
- Pseudo affiché au premier lancement : `DEFAULT_USER` dans `js/app.js`.
- Après chaque modification, augmenter `VERSION` dans `sw.js`, sinon le téléphone garde l'ancienne version. La nouvelle sert au deuxième lancement.
- Essai en local : `python3 -m http.server` dans ce dossier, puis `http://localhost:8000`.

## Composants

- [Stockfish.js 18.0.8](https://github.com/nmrugg/stockfish.js), © Chess.com, LLC, GPLv3 (`engine/LICENCE-GPLv3.txt`)
- [chess.js 1.4.0](https://github.com/jhlywa/chess.js), © Jeff Hlywa, BSD 2 clauses (texte dans `vendor/chess.js`)
- Ouvertures : [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings), domaine public (CC0)
- Archivo, © The Archivo Project Authors, SIL OFL 1.1 (`fonts/LICENCE-OFL.txt`)
- Pièces de Colin M.L. Burnett, CC BY-SA 3.0, via Wikimedia Commons
