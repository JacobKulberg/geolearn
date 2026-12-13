// Continent and region for every country, following the UN geoscheme (M49),
// with the Americas split into North and South America. Keys are display
// names, i.e. after fullName().
const GROUPS = {
  Africa: {
    'Northern Africa': ['Algeria', 'Egypt', 'Libya', 'Morocco', 'Sudan', 'Tunisia'],
    'Eastern Africa': [
      'Burundi', 'Comoros', 'Djibouti', 'Eritrea', 'Ethiopia', 'Kenya', 'Madagascar', 'Malawi',
      'Mauritius', 'Mozambique', 'Rwanda', 'Seychelles', 'Somalia', 'South Sudan', 'Tanzania',
      'Uganda', 'Zambia', 'Zimbabwe',
    ],
    'Middle Africa': [
      'Angola', 'Cameroon', 'Central African Republic', 'Chad', 'Congo',
      'Democratic Republic of the Congo', 'Equatorial Guinea', 'Gabon', 'São Tomé and Príncipe',
    ],
    'Southern Africa': ['Botswana', 'Eswatini', 'Lesotho', 'Namibia', 'South Africa'],
    'Western Africa': [
      'Benin', 'Burkina Faso', 'Cabo Verde', "Côte d'Ivoire", 'Gambia', 'Ghana', 'Guinea',
      'Guinea-Bissau', 'Liberia', 'Mali', 'Mauritania', 'Niger', 'Nigeria', 'Senegal',
      'Sierra Leone', 'Togo',
    ],
  },
  Asia: {
    'Central Asia': ['Kazakhstan', 'Kyrgyzstan', 'Tajikistan', 'Turkmenistan', 'Uzbekistan'],
    'Eastern Asia': ['China', 'Japan', 'Mongolia', 'North Korea', 'South Korea', 'Taiwan'],
    'Southeastern Asia': [
      'Brunei', 'Cambodia', 'Indonesia', 'Laos', 'Malaysia', 'Myanmar', 'Philippines',
      'Singapore', 'Thailand', 'Timor-Leste', 'Vietnam',
    ],
    'Southern Asia': [
      'Afghanistan', 'Bangladesh', 'Bhutan', 'India', 'Iran', 'Maldives', 'Nepal', 'Pakistan',
      'Sri Lanka',
    ],
    'Western Asia': [
      'Armenia', 'Azerbaijan', 'Bahrain', 'Cyprus', 'Georgia', 'Iraq', 'Israel', 'Jordan',
      'Kuwait', 'Lebanon', 'Oman', 'Qatar', 'Saudi Arabia', 'Syria', 'Turkey',
      'United Arab Emirates', 'Yemen',
    ],
  },
  Europe: {
    'Eastern Europe': [
      'Belarus', 'Bulgaria', 'Czechia', 'Hungary', 'Moldova', 'Poland', 'Romania', 'Russia',
      'Slovakia', 'Ukraine',
    ],
    'Northern Europe': [
      'Denmark', 'Estonia', 'Finland', 'Iceland', 'Ireland', 'Latvia', 'Lithuania', 'Norway',
      'Sweden', 'United Kingdom',
    ],
    'Southern Europe': [
      'Albania', 'Andorra', 'Bosnia and Herzegovina', 'Croatia', 'Greece', 'Italy', 'Kosovo',
      'Malta', 'Montenegro', 'North Macedonia', 'Portugal', 'San Marino', 'Serbia', 'Slovenia',
      'Spain', 'Vatican City',
    ],
    'Western Europe': [
      'Austria', 'Belgium', 'France', 'Germany', 'Liechtenstein', 'Luxembourg', 'Monaco',
      'Netherlands', 'Switzerland',
    ],
  },
  'North America': {
    'Northern America': ['Canada', 'United States'],
    'Central America': [
      'Belize', 'Costa Rica', 'El Salvador', 'Guatemala', 'Honduras', 'Mexico', 'Nicaragua',
      'Panama',
    ],
    Caribbean: [
      'Antigua and Barbuda', 'Bahamas', 'Barbados', 'Cuba', 'Dominica', 'Dominican Republic',
      'Grenada', 'Haiti', 'Jamaica', 'Saint Kitts and Nevis', 'Saint Lucia',
      'Saint Vincent and the Grenadines', 'Trinidad and Tobago',
    ],
  },
  'South America': {
    'South America': [
      'Argentina', 'Bolivia', 'Brazil', 'Chile', 'Colombia', 'Ecuador', 'Guyana', 'Paraguay',
      'Peru', 'Suriname', 'Uruguay', 'Venezuela',
    ],
  },
  Oceania: {
    'Australia and New Zealand': ['Australia', 'New Zealand'],
    Melanesia: ['Fiji', 'Papua New Guinea', 'Solomon Islands', 'Vanuatu'],
    Micronesia: ['Kiribati', 'Marshall Islands', 'Micronesia', 'Nauru', 'Palau'],
    Polynesia: ['Samoa', 'Tonga', 'Tuvalu'],
  },
};

// Disputed areas, placed the same way.
const DISPUTED = {
  'Western Sahara': ['Africa', 'Northern Africa'],
  Somaliland: ['Africa', 'Eastern Africa'],
  'Northern Cyprus': ['Asia', 'Western Asia'],
  Palestine: ['Asia', 'Western Asia'],
  'Siachen Glacier': ['Asia', 'Southern Asia'],
};

// Territories, placed where they are (UN M49), not where their country is.
const TERRITORIES = {
  'North America': {
    'Northern America': ['Bermuda', 'Greenland', 'Saint Pierre and Miquelon'],
    Caribbean: [
      'Anguilla', 'Aruba', 'British Virgin Islands', 'Cayman Islands', 'Curaçao', 'Montserrat',
      'Puerto Rico', 'Saint Barthélemy', 'Saint Martin', 'Sint Maarten',
      'Turks and Caicos Islands', 'U.S. Virgin Islands',
    ],
  },
  'South America': {
    'South America': ['Falkland Islands', 'South Georgia and the South Sandwich Islands'],
  },
  Europe: {
    'Northern Europe': ['Åland Islands', 'Faroe Islands', 'Guernsey', 'Isle of Man', 'Jersey'],
  },
  Africa: {
    'Eastern Africa': ['British Indian Ocean Territory', 'French Southern and Antarctic Lands'],
    'Western Africa': ['Saint Helena'],
  },
  Asia: {
    'Eastern Asia': ['Hong Kong', 'Macao'],
  },
  Oceania: {
    'Australia and New Zealand': [
      'Ashmore and Cartier Islands', 'Christmas Island and Cocos Islands',
      'Heard Island and McDonald Islands', 'Norfolk Island',
    ],
    Melanesia: ['New Caledonia'],
    Micronesia: ['Guam', 'Northern Mariana Islands'],
    Polynesia: [
      'American Samoa', 'Cook Islands', 'French Polynesia', 'Niue', 'Pitcairn Islands',
      'Wallis and Futuna',
    ],
  },
};

export const CONTINENTS = Object.keys(GROUPS);
export const regionsOf = (continent) => Object.keys(GROUPS[continent]);

const PLACE = new Map();
for (const groups of [GROUPS, TERRITORIES]) {
  for (const [continent, regions] of Object.entries(groups)) {
    for (const [region, names] of Object.entries(regions)) {
      for (const name of names) PLACE.set(name, { continent, region });
    }
  }
}
for (const [name, [continent, region]] of Object.entries(DISPUTED)) PLACE.set(name, { continent, region });

export const placeOf = (name) => PLACE.get(name) ?? { continent: null, region: null };
