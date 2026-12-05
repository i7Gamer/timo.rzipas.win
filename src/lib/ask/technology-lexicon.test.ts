import { describe, expect, it } from 'vitest';
import { normalize } from './catalog';
import {
  namesUnrecordedTechnology,
  technologiesNamed,
} from './technology-lexicon';

const names = (question: string) =>
  technologiesNamed(question).map(({ name }) => name);
const vocabulary = (text: string) => normalize(text).split(' ');

describe('technologiesNamed', () => {
  it.each([
    ['Has Timo used Flask-Login?', ['Flask-Login']],
    ['Hat Timo Flask Login benutzt?', ['Flask-Login']],
    ['Did Timo write C++ plug-ins at Stadler?', ['C++']],
    ['Hat Timo bei Stadler C++-Plug-ins geschrieben?', ['C++']],
    ['Did Timo write C# plug-ins?', ['C#']],
    ['Did Timo write C plug-ins?', ['C']],
    ['Did Timo use Java Swing?', ['Java Swing']],
    ['Did Timo use JavaScript?', ['JavaScript']],
    ['Did Timo use Spring Boot?', ['Spring Boot']],
    ['Did Timo use Flask and Django?', ['Flask', 'Django']],
    ['Did Timo use ASP.NET?', ['ASP.NET']],
    ['Did Timo use Node.js?', ['Node.js']],
    ['Did Timo use Go for it?', ['Go']],
    ['Does Timo know Python, Go and Rust?', ['Python', 'Go', 'Rust']],
    ['Is Timo fluent in R?', ['R']],
    ['Hat Timo mit Swift gearbeitet?', ['Swift']],
    ['Did Timo write Rust code?', ['Rust']],
    ['Did Timo write Go code?', ['Go']],
    ['Was Rust used for SpotifyTracker?', ['Rust']],
    ["Is Rust part of SpotifyTracker's stack?", ['Rust']],
    ['Gehört Rust zum Stack von SpotifyTracker?', ['Rust']],
    ['Does SpotifyTracker depend on Go?', ['Go']],
    ['Does SpotifyTracker require Swift?', ['Swift']],
    ['Does SpotifyTracker include Rust?', ['Rust']],
    ['Is SpotifyTracker powered by Rust?', ['Rust']],
    ['Does SpotifyTracker run on Spring?', ['Spring']],
    ['Läuft SpotifyTracker auf Rust?', ['Rust']],
    ['Hängt SpotifyTracker von Go ab?', ['Go']],
    ['Hat SpotifyTracker eine Abhängigkeit zu Rust?', ['Rust']],
    ['Does SpotifyTracker use Flask-Security?', ['Flask-Security']],
    ['Does SpotifyTracker depend on Spring Boot?', ['Spring Boot']],
    ['Was Rust written for SpotifyTracker?', ['Rust']],
    ['Is Rust used anywhere on the site?', ['Rust']],
    ['Was SpotifyTracker built in Go?', ['Go']],
    ['Hat Timo für SpotifyTracker Rust verwendet?', ['Rust']],
    ['Hat Timo für SpotifyTracker Go benutzt?', ['Go']],
    ['Wurde Swift für die App eingesetzt?', ['Swift']],
    ['Wurde Rust für SpotifyTracker verwendet?', ['Rust']],
    ['Ist SpotifyTracker in Rust geschrieben?', ['Rust']],
    ['Ist SpotifyTracker Rust-basiert?', ['Rust']],
    ['Hat Timo SpotifyTracker in Go programmiert?', ['Go']],
  ])('finds the technologies of %j', (question, expected) => {
    expect(names(question)).toEqual(expected);
  });

  it.each([
    'Did Timo write the CV himself?',
    'Did he use a camera?',
    'Did Timo go to Stadler?',
    'Will he go there?',
    'Is there a rust stain on the camera?',
    'Did Timo spring into action?',
    'Is it an express delivery?',
    'Is Plan C ready?',
    'Did he swiftly answer?',
    'Hat Timo viel Rost gesehen?',
    'What does the R in R&D stand for?',
    'Is the stack of the bike rusty?',
    'Does the stack of plates fall? Go ahead.',
    'Is Rust part of the bike frame?',
    'Gehört Rost zum Fahrrad?',
    'Did the Rust on the bike spread?',
    'Will he go to the conference?',
    'Wir gehen zur Spring-Messe.',
    'Hat Timo den Express am Bahnhof genommen?',
    'Did Timo get the Swift reply from the office?',
    'Wo wurde das Foto vom Rust-Ring gemacht?',
  ])('finds no technology in %j', (question) => {
    expect(names(question)).toEqual([]);
  });

  it('keeps the longer name over the parent it contains', () => {
    expect(names('Has Timo used Flask-Login?')).not.toContain('Flask');
    expect(names('Did Timo use Java Swing?')).not.toContain('Java');
  });
});

describe('namesUnrecordedTechnology', () => {
  const python = vocabulary('Python Flask SQLite SpotifyTracker');
  const csharp = vocabulary('C# SQL plug-ins Outlook Stadler');

  it.each([
    ['Has Timo used Flask-Login?', python],
    ["Is Rust part of SpotifyTracker's stack?", python],
    ['Gehört Rust zum Stack von SpotifyTracker?', python],
    ['Does SpotifyTracker use Flask-Security?', python],
    ['Does SpotifyTracker require Go?', python],
    ['Hängt SpotifyTracker von Django ab?', python],
    ['Did Timo use Django for SpotifyTracker?', python],
    ['Did Timo write C++ plug-ins at Stadler?', csharp],
    ['Hat Timo bei Stadler C++-Plug-ins geschrieben?', csharp],
    ['Did Timo write C plug-ins at Stadler?', csharp],
    ['Did Timo write F# plug-ins at Stadler?', csharp],
  ])('flags %j', (question, recorded) => {
    expect(namesUnrecordedTechnology(question, recorded)).toBe(true);
  });

  it.each([
    ['Has Timo used Flask?', python],
    ["Is Flask part of SpotifyTracker's stack?", python],
    ['Gehört Flask zum Stack von SpotifyTracker?', python],
    ['Does SpotifyTracker depend on Python?', python],
    ['Läuft SpotifyTracker auf Python?', python],
    ['Did Timo use Python for SpotifyTracker?', python],
    ['Has Timo used Python and Flask?', python],
    ['Did Timo write C# plug-ins at Stadler?', csharp],
    ['Hat Timo bei Stadler C#-Plug-ins geschrieben?', csharp],
    ['Did Timo write the CV himself?', python],
    ['Did he use a camera?', python],
  ])('leaves %j covered', (question, recorded) => {
    expect(namesUnrecordedTechnology(question, recorded)).toBe(false);
  });
});

describe('round 20 lexicon edges', () => {
  it.each([
    ['Does Timo know Rust&Flask?', ['Rust', 'Flask']],
    ['Does Timo know Rust & Flask?', ['Rust', 'Flask']],
    ['Does Timo know Python&Go?', ['Python', 'Go']],
    ['Does Timo know C&C++?', ['C', 'C++']],
    ['Does Timo know C, C++ and C#?', ['C', 'C++', 'C#']],
    ['Does Timo know C#?', ['C#']],
    ['Does Timo know C++?', ['C++']],
  ])('"%s" names %j', (question, expected) => {
    expect(names(question)).toEqual(expected);
  });

  it.each([
    'Has Timo used Flask-RESTful?',
    'Hat Timo Flask-Admin benutzt?',
    'Has Timo used Django-REST?',
  ])('"%s" is an unrecorded extension, not its parent', (question) => {
    expect(names(question)).toHaveLength(1);
    expect(
      namesUnrecordedTechnology(question, vocabulary('Python Flask Django')),
    ).toBe(true);
  });

  it('still records a listed extension and a parent alone', () => {
    expect(names('Has Timo used Flask-Login?')).toEqual(['Flask-Login']);
    expect(
      namesUnrecordedTechnology(
        'Has Timo used Flask?',
        vocabulary('Python Flask'),
      ),
    ).toBe(false);
  });

  it.each([
    'Does Timo like rust on old cars?',
    'Is there rust in the car?',
    'Is rust a problem?',
    'Hat Timo rust entfernt?',
  ])('lowercase rust in "%s" is a plain word', (question) => {
    expect(names(question)).toEqual([]);
  });

  it.each([
    ['Does Timo write rust code?', ['Rust']],
    ['Hat Timo mit rust gearbeitet?', ['Rust']],
  ])(
    'lowercase rust in a technology slot "%s" counts',
    (question, expected) => {
      expect(names(question)).toEqual(expected);
    },
  );
});

describe('lowercase technologies in a stack slot', () => {
  it.each([
    ['Does SpotifyTracker have rust in its stack?', ['Rust']],
    ['Is rust part of the stack?', ['Rust']],
    ['Hat SpotifyTracker rust im Stack?', ['Rust']],
    ['Does the project use go in its tech stack?', ['Go']],
  ])('"%s" names %j', (question, expected) => {
    expect(names(question)).toEqual(expected);
  });

  it.each([
    'Is there rust on the old car?',
    'Does the stack of rust bother him?',
    'Did the rust stack up in the garage?',
    'Hat das Auto rust im Garten?',
  ])('ordinary prose "%s" names nothing', (question) => {
    expect(names(question)).toEqual([]);
  });
});
