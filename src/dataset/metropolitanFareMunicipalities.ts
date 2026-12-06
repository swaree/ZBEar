import type { Municipality } from "./buildMetropolitanFareArea";

/**
 * The municipalities of the Metropolitan Fare Area: the ATM's rings (corones) 1 and 2, where a transit
 * journey costs a single zone under the tarifa metropolitana. Hand-maintained; keyed by INE code, which
 * the build matches against OSM's `ine:municipio`.
 */
export const metropolitanFareMunicipalities: Municipality[] = [
  // Ring 1
  { ine: "08015", name: "Badalona" },
  { ine: "08019", name: "Barcelona" },
  { ine: "08056", name: "Castelldefels" },
  { ine: "08073", name: "Cornellà de Llobregat" },
  { ine: "08077", name: "Esplugues de Llobregat" },
  { ine: "08089", name: "Gavà" },
  { ine: "08101", name: "l'Hospitalet de Llobregat" },
  { ine: "08125", name: "Montcada i Reixac" },
  { ine: "08126", name: "Montgat" },
  { ine: "08169", name: "el Prat de Llobregat" },
  { ine: "08194", name: "Sant Adrià de Besòs" },
  { ine: "08200", name: "Sant Boi de Llobregat" },
  { ine: "08211", name: "Sant Feliu de Llobregat" },
  { ine: "08217", name: "Sant Joan Despí" },
  { ine: "08221", name: "Sant Just Desvern" },
  { ine: "08245", name: "Santa Coloma de Gramenet" },
  { ine: "08282", name: "Tiana" },
  { ine: "08301", name: "Viladecans" },
  // Ring 2
  { ine: "08904", name: "Badia del Vallès" },
  { ine: "08252", name: "Barberà del Vallès" },
  { ine: "08020", name: "Begues" },
  { ine: "08054", name: "Castellbisbal" },
  { ine: "08266", name: "Cerdanyola del Vallès" },
  { ine: "08068", name: "Cervelló" },
  { ine: "08072", name: "Corbera de Llobregat" },
  { ine: "08123", name: "Molins de Rei" },
  { ine: "08157", name: "Pallejà" },
  { ine: "08905", name: "la Palma de Cervelló" },
  { ine: "08158", name: "el Papiol" },
  { ine: "08180", name: "Ripollet" },
  { ine: "08196", name: "Sant Andreu de la Barca" },
  { ine: "08204", name: "Sant Climent de Llobregat" },
  { ine: "08205", name: "Sant Cugat del Vallès" },
  { ine: "08263", name: "Sant Vicenç dels Horts" },
  { ine: "08244", name: "Santa Coloma de Cervelló" },
  { ine: "08289", name: "Torrelles de Llobregat" },
];
