// Alerte téléphone via ntfy.sh si la note du soir dépasse un seuil.
// Usage : node alerte.js <sujet-ntfy> [seuil=70] [lat=45.5017] [lon=-73.5673] [nom=Montréal]
// ponytail: n'applique pas la calibration (elle vit dans le navigateur) ; l'exporter dans un fichier si l'écart devient gênant.
const S = require('./score.js');
const [topic, seuil = 70, lat = 45.5017, lon = -73.5673, nom = 'Montréal'] = process.argv.slice(2);
if (!topic) { console.error('Usage : node alerte.js <sujet-ntfy> [seuil] [lat] [lon] [nom]'); process.exit(1); }

(async () => {
  const { days: [d] } = await S.forecast(+lat, +lon, 1);
  console.log(`${nom} ${d.date} : note ${d.score}/100, confiance ${d.confidence} %, coucher ${d.sunset?.slice(11)}`);
  if (d.score == null || d.score < +seuil) return;
  const r = await fetch('https://ntfy.sh/', {
    method: 'POST',
    body: JSON.stringify({
      topic, tags: ['sunrise'],
      title: `Beau coucher de soleil ce soir à ${nom} : ${d.score}/100`,
      message: `Coucher à ${d.sunset.slice(11)}. Confiance ${d.confidence} %. Modèles : ${d.runs.map(x => x.model.split('_')[0].toUpperCase() + ' ' + x.score).join(', ')}`,
    }),
  });
  if (!r.ok) throw new Error('ntfy ' + r.status);
  console.log('Notification envoyée.');
})().catch(e => { console.error(e.message); process.exit(1); });
