// Story, table talk and deals. Draft text for Arome to edit; nothing here is generated at runtime.

export const ACTS = [
  { name: 'Harbour Mouth', boss: 'clerk', bossName: 'The Clerk' },
  { name: 'The Narrows', boss: 'fence', bossName: 'The Fence' },
  { name: 'City Gate', boss: 'colonel', bossName: 'The Colonel' },
] as const;

export const SCENES: Record<string, string[]> = {
  patrol: [
    'Fog rolls in off the harbour mouth. A patrol cutter idles at the buoy line, its captain bored and listening for lies.',
    'The Narrows pinch the strait to a ribbon of black water. Patrols here are paid by the seizure, and they are hungry.',
    'Searchlights sweep the approach to the City Gate. Every boat that gets this far has already been sold out once.',
  ],
  informant: [
    'A fisherman mends a net that has no holes. For a crate, he says, he remembers things about the people who run this water.',
    'The informant at the Narrows drinks alone and talks to no one, except for money.',
    "The Colonel's own clerk sells secrets from a rowing boat under the gate. Nobody asks how he is still alive.",
  ],
  cove: [
    'An old smugglers\' cove, half-silted. Whatever was hidden here was hidden by people who are not coming back for it.',
    'The rocks of the Narrows hide more than reefs. Three rounds, and then the tide closes the channel.',
    'Under the gate wall the water is shallow and the caches are older than the city. Search fast.',
  ],
  market: [
    'A floating market lashed together from hulls. Everything has a price, including the boat you came in on.',
    "The Fence's cousins run a market at the bend. They will sell you a better boat and tell him what you bought.",
    'A night market under the gate, lit by stolen lamps. Last chance to refit before the Colonel.',
  ],
  harbour: [
    'A quiet harbour where seized boats are auctioned on Thursdays. It is Thursday.',
    'The impound at the Narrows is guarded by one man and a dog. Both can be paid.',
    'The gate impound. Ransom is steep, and the clerk counts every crate twice.',
  ],
  boss: [
    'The Clerk keeps the ledger of the harbour mouth. He plays the odds, never the player, and he has never been wrong about a count.',
    'The Fence sails a Runner and a Ghost and moves twice before you move once. He bluffs because it works.',
    'The Colonel calls early and asks questions every round. He has closed this gate to better smugglers than you.',
  ],
};

export const PAGES = [
  'Page 1. The strait was free water once. The first patrols were fishermen paid to look the other way, and then paid to look.',
  'Page 2. The Clerk kept two ledgers. One for the harbour master, one for himself. Only the second ever balanced.',
  'Page 3. Nobody chose the fog. It came with the new city, the same year the gate was built.',
  'Page 4. A Ghost is a boat with nothing in it. The trick is making them count it anyway.',
  "Page 5. The Fence was the Clerk's apprentice. He left the day he learned the Clerk never bluffed.",
  'Page 6. Every boat seized at the Narrows is sold back to a smuggler within the week. The patrol knows. The patrol buys.',
  'Page 7. The Runner is not one person. It is whoever owes the Colonel the most this season.',
  'Page 8. The coves were dug by the first smugglers, who hid cargo from each other more than from the law.',
  'Page 9. A patrol sweep counts hulls, not people. Nobody on the water has forgotten that, and nobody says it aloud.',
  'Page 10. The Colonel asks questions every round because he once lost a fleet to a single honest bid.',
  'Page 11. The gate opens for anyone carrying five crates. That is not a law; it is a price.',
  'Page 12. When the fog lifts, every track is drawn on the water for anyone to read. That is the only honest hour in the strait.',
];

export const ENDINGS = {
  rich: 'You come through the City Gate riding low with cargo. The Colonel watches you pass and writes your name in a ledger he does not show anyone. Next season, the strait will know you.',
  middling: 'You make the gate with a light hold and a lighter fleet. Enough to pay your debts, not enough to stop running. The fog will be back tomorrow.',
  thin: 'One crate, one boat, one gap in the searchlights. You are through, and you are broke. Some smugglers would call that winning.',
  lost: 'The patrol takes the last of it at dawn. Your boats will be sold back to someone else by Thursday.',
};

export const DEALS = [
  { boss: 'clerk', text: 'The Clerk offers a ledger page: pay one crate and start his table with an extra ping.', cost: 1 },
  { boss: 'fence', text: 'The Fence offers passage: pay two crates and skip his table entirely. No trait for your boats.', cost: 2 },
  { boss: 'colonel', text: "The Colonel offers a trade: let him ask about your fleet once more, and he will tell you how he plays.", cost: 0 },
];

export const TALK: Record<string, { open: string[]; raise: string[]; call: string[]; win: string[]; lose: string[] }> = {
  clerk: {
    open: ['The ledger says this is likely.', 'Let us begin with what the numbers allow.'],
    raise: ['Still within the odds.', 'A reasonable figure.'],
    call: ['That does not add up.', 'I will need to see the count.'],
    win: ['As expected.', 'The count is never wrong.'],
    lose: ['An outlier. It happens.', 'Noted, and corrected.'],
  },
  fence: {
    open: ['Let us make this interesting.', 'Try and keep up.'],
    raise: ['Higher. Obviously.', 'You want to call that? Go on.'],
    call: ["Liar. I'd know.", 'Sweep it.'],
    win: ['Told you.', 'Pleasure doing business.'],
    lose: ['Fine. Once.', "You got lucky, that's all."],
  },
  colonel: {
    open: ['State your cargo.', 'We will start honestly. For now.'],
    raise: ['I have heard worse lies.', 'Continue.'],
    call: ['Enough. Sweep the lane.', 'I do not believe you.'],
    win: ['Seize it.', 'Another one for the impound.'],
    lose: ['Hm. Pass.', 'You may go. This time.'],
  },
  runner: {
    open: ['Same water, different night.', 'You again.'],
    raise: ['I can go higher than that.', "Don't look at me like that."],
    call: ['Nope. Not buying it.', 'Call.'],
    win: ['Ha. Next time.', 'Should have stayed home.'],
    lose: ['Ugh.', 'I owe the Colonel for that one.'],
  },
  captain: {
    open: ['Routine sweep.', 'Papers, please.'],
    raise: ['Mm.', 'Noted.'],
    call: ['Sweep that lane.', 'Check it.'],
    win: ['Seized.', 'Into the impound.'],
    lose: ['Clear. Move along.', 'Pass.'],
  },
};
