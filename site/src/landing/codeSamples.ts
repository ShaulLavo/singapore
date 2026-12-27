import { MAIN_TS } from '../examples/playground/sample'
import type { PreviewLanguage } from '../manual/languages'
import { WORKBENCH_CODE_SAMPLE } from './samples'

export type CodeSample = {
  readonly language: PreviewLanguage
  readonly label: string
  readonly filename: string
  readonly text: string
}

export const CODE_SAMPLES: readonly CodeSample[] = [
  { language: 'tsx', label: 'React TSX', filename: 'Workspace.tsx', text: WORKBENCH_CODE_SAMPLE },
  { language: 'typescript', label: 'TypeScript', filename: 'main.ts', text: MAIN_TS },
  {
    language: 'javascript',
    label: 'JavaScript',
    filename: 'group.js',
    text: `// Collect the stops on each route.
export function groupByLine(stops) {
  const lines = new Map()
  for (const { line, name } of stops) {
    const route = lines.get(line) ?? []
    lines.set(line, route.concat(name))
  }
  return lines
}

const stops = [
  { line: 'East West', name: 'Bugis' },
  { line: 'Circle', name: 'Esplanade' },
  { line: 'East West', name: 'Lavender' },
]
console.log(groupByLine(stops))
`,
  },
  {
    language: 'rust',
    label: 'Rust',
    filename: 'route.rs',
    text: `#[derive(Debug)]
struct Route<'a> {
    name: &'a str,
    stops: Vec<&'a str>,
}

impl<'a> Route<'a> {
    fn first_stop(&self) -> Option<&&'a str> {
        self.stops.first()
    }
}

fn main() {
    let line = Route {
        name: "Circle Line",
        stops: vec!["Dhoby Ghaut", "Bras Basah", "Esplanade"],
    };
    println!("{} starts at {:?}", line.name, line.first_stop());
}
`,
  },
  {
    language: 'python',
    label: 'Python',
    filename: 'departures.py',
    text: `from dataclasses import dataclass

@dataclass(frozen=True)
class Departure:
    station: str
    minutes: int

    def display(self) -> str:
        if self.minutes == 0:
            return f"{self.station} · arriving"
        return f"{self.station} · {self.minutes} min"

trains = [Departure("Bugis", 3), Departure("Lavender", 0)]
for train in sorted(trains, key=lambda item: item.minutes):
    print(train.display())
`,
  },
  {
    language: 'c',
    label: 'C',
    filename: 'platform.c',
    text: `#include <stdio.h>
#define CAPACITY 120

struct Platform {
    const char *name;
    int waiting;
};

int free_spaces(const struct Platform *platform) {
    return CAPACITY - platform->waiting;
}

int main(void) {
    struct Platform stop = { "Orchard", 36 };
    printf("%s: %d spaces\\n", stop.name, free_spaces(&stop));
    return 0;
}
`,
  },
  {
    language: 'cpp',
    label: 'C++',
    filename: 'route.cpp',
    text: `#include <iostream>
#include <string>
#include <vector>

template <typename T>
void print_stops(const std::vector<T>& stops) {
    for (const auto& stop : stops) {
        std::cout << stop << '\\n';
    }
}

int main() {
    std::vector<std::string> line{"Orchard", "Somerset"};
    print_stops(line);
}
`,
  },
  {
    language: 'zig',
    label: 'Zig',
    filename: 'fares.zig',
    text: `const std = @import("std");

const Trip = struct {
    stops: u16,
    cents_per_stop: u16,

    pub fn fare(self: Trip) u32 {
        return @as(u32, self.stops) * self.cents_per_stop;
    }
};

pub fn main() void {
    const trip = Trip{ .stops = 6, .cents_per_stop = 20 };
    std.debug.print("Fare: {d} cents\\n", .{trip.fare()});
}
`,
  },
  {
    language: 'go',
    label: 'Go',
    filename: 'main.go',
    text: `package main

import "fmt"

type Line struct {
    Name  string
    Stops []string
}

func (l Line) Describe() string {
    return fmt.Sprintf("%s: %d stops", l.Name, len(l.Stops))
}

func main() {
    line := Line{"Downtown", []string{"Expo", "Upper Changi"}}
    fmt.Println(line.Describe())
}
`,
  },
  {
    language: 'java',
    label: 'Java',
    filename: 'Station.java',
    text: `import java.util.List;

public record Station(String name, int exits) {
    public static void main(String[] args) {
        var stations = List.of(
            new Station("HarbourFront", 5),
            new Station("Bayfront", 4)
        );

        stations.stream()
            .filter(station -> station.exits() > 3)
            .map(Station::name)
            .forEach(System.out::println);
    }
}
`,
  },
  {
    language: 'csharp',
    label: 'C#',
    filename: 'Departure.cs',
    text: `using System;

public record Departure(string Line, int Minutes)
{
    public string Display() =>
        Minutes == 0 ? "Arriving" : $"{Line} in {Minutes} min";

    public static void Main()
    {
        var next = new Departure("North East", 3);
        Console.WriteLine(next.Display());
    }
}
`,
  },
  {
    language: 'css',
    label: 'CSS',
    filename: 'route.css',
    text: `/* A station marker on the route map */
.station {
  --route: #26705a;
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
}

.station::before {
  content: "";
  width: 12px;
  height: 12px;
  background: var(--route);
  border-radius: 50%;
}
`,
  },
  {
    language: 'json',
    label: 'JSON',
    filename: 'stations.json',
    text: `{
  "line": "North South",
  "running": true,
  "next": [
    { "station": "Orchard", "minutes": 2 },
    { "station": "Somerset", "minutes": 4 }
  ],
  "notice": null
}
`,
  },
  {
    language: 'jsonc',
    label: 'JSONC',
    filename: 'display.jsonc',
    text: `{
  // Show the nearest three arrivals.
  "limit": 3,
  "display": {
    "language": "en",
    "showTransfers": true,
    "refreshSeconds": 15
  }
}
`,
  },
]
