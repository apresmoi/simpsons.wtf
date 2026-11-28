// Display labels only. Catalog identities and shared stories remain unchanged.
const labels: Record<string, string> = {
  Homero: 'Homer', Abuelo: 'Grampa', 'Hombre de las historietas': 'Comic Book Guy',
  'Encargado de animales': 'Animal handler', 'Director de cine': 'Film director',
  'Hombre Radioactivo': 'Radioactive Man', 'Niño Fisión': 'Fallout Boy',
  'Capitán': 'Sea Captain', 'Inspector nuclear': 'Nuclear inspector',
  'Señorita Albright': 'Miss Albright', 'Bob Patiño': 'Sideshow Bob',
  'Médico militar': 'Military doctor', 'Tony el Gordo': 'Fat Tony',
  Jefe: 'Chief', 'Guía de Duff': 'Duff guide', 'Inspector laboral': 'Labor inspector',
  'Familia reunida en la cocina': 'Family together in the kitchen',
  'Bart y Milhouse limpian el órgano': 'Bart and Milhouse clean the organ',
  'Milhouse habla en la iglesia': 'Milhouse talks in church',
  'Homero y Bart en la tienda de televisores': 'Homer and Bart at the TV store',
  'Homero sostiene muñecos de una boda': 'Homer holds wedding figurines',
};
export const displayLabel = (value: string) => labels[value] || value;
