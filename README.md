# webTempsReels

Suivi de commandes en direct pour une boutique. Les commandes sont créées par une API REST, et une page de suivi se met à jour en Server-Sent Events, sans rechargement.

Dépôt Git : https://github.com/MathurinChrist/webTempsReelsFinal

## Lancement

Docker doit être installé. Depuis ce dossier :

```bash
docker compose up --build -d  ou  avec les commades make de Makefile
make up
```
Le site répond sur http://localhost:3000 .
`make up` exécute `docker compose up --build -d`. Le site répond sur http://localhost:3000 .
`make down` arrête le projet. `make logs` affiche les logs.

Le site répond sur http://localhost:3000 .

## collection api de toutes les routes, vous pourriez la lancer dans postman et tester toutes les routes.

Les clients, les produits et les commandes sont stockés avec JsonDB, dans le volume Docker `shop-data`. Ils restent après un redémarrage du conteneur.

## comment faire pour tester l'application et le temps réel que j'ai mis en place.
1. Ouvrir http://localhost:3000   ( mieux ouvrir deux onglets pour bien suivre ça)
2. Créer une commande (client, produit, quantité)
3. Cliquer sur **Suivre** pour ouvrir la page de cette commande
4. **Avancer** passe la commande de « en préparation » à « expédiée », puis à « livrée »
5. Vingt secondes après l’expédition, le serveur passe la commande en « livrée » tout seul
6. **Annuler** n’est possible qu’en préparation : le stock revient au produit

## API

Les erreurs sont cette forme `{ "error": "message" }`.

| Méthode | Route | Rôle | Succès | Erreurs |
| --- | --- | --- | --- | --- |
| GET | `/api/users` | Liste des clients | 200 | |
| GET | `/api/products` | Liste des produits et de leur stock | 200 | |
| GET | `/api/orders` | Liste des commandes | 200 | |
| GET | `/api/orders/:id` | Une commande | 200 | 400 id invalide, 404 introuvable |
| POST | `/api/orders` | Créer une commande | 201 | 400 champs invalides, 404 client ou produit, 409 stock insuffisant |
| POST | `/api/orders/:id/advance` | Avancer d’un statut | 200 | 400 id invalide, 404, 409 statut final ou annulé |
| POST | `/api/orders/:id/cancel` | Annuler une commande en préparation | 200 | 400 id invalide, 404, 409 déjà expédiée, livrée ou annulée |
| GET | `/api/orders/:id/events` | Flux SSE de cette commande seulement | 200 | 400 id invalide, 404 |

## collection api pour tester ces api:
confère ce fichier: webTempsReels.postman_collection.json
Création :

```json
{ "userId": 1, "productId": 1, "quantity": 1 }
```

### Server-Sent Events

`GET /api/orders/:id/events` ne contient que les événements de la commande demandée. Le tri est fait par le serveur.

Événements :

- `order` : commande créée, statut changé, ou commande annulée. Le `data` est la commande.
- `stock` : stock modifié par cette commande. Le `data` est `{ "orderId", "productId", "stock" }`.

Chaque événement a un `id`. Après une coupure, le navigateur renvoie `Last-Event-ID` et le serveur ne renvoie que les événements manqués de cette commande.

Le serveur envoie `retry: 5000` : le navigateur attend 5 secondes avant une reconnexion.

Un commentaire `: ping` part toutes les 15 secondes, pour garder la connexion derrière un proxy qui coupe au bout de 30 secondes d’inactivité.

Quand la commande est livrée ou annulée, le serveur ferme le flux. La page appelle `close()` et ne se reconnecte plus.

Un client qui quitte la page est retiré des abonnés à la fermeture de la connexion.

## Exigences

- F1. Fait — 2 clients, 3 produits, JsonDB, données conservées au redémarrage
- F2. Fait — contrôle des champs, du client, du produit et du stock
- F3. Fait — un seul pas : préparation, expédiée, livrée
- F4. Fait — annulation seulement en préparation, stock rendu
- F5. Fait — livraison automatique 20 secondes après l’expédition
- F6. Fait — API ci-dessus
- F7. Fait — événements SSE nommés `order` et `stock`
- F8. Fait — abonné retiré à la déconnexion
- F9. Fait — page `/suivi.html?id=...`
- F10. Fait — le serveur n’envoie que les événements de cette commande
- B1. Fait — reprise avec `Last-Event-ID`
- B2. Fait — fin du flux une fois livrée ou annulée
- B3. Fait — `retry: 5000`
- B4. Fait — ping toutes les 15 secondes
