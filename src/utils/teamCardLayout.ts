export interface TeamCardRowLayout<T> {
  rowIndex: number;
  items: T[];
  /** Number of equal columns defining each card's width so shorter rows center beneath gaps. */
  columnsPerRow: number;
}

/**
 * Groups participating teams into exact desktop rows based on team count:
 * - 3 teams: [2, 1] (row 2 centered beneath gap between cards 1 & 2)
 * - 4 teams: [2, 2] (aligned)
 * - 5 teams: [3, 2] (row 2 centered beneath gaps between cards 1-2 & 2-3)
 * - 6 teams: [3, 3] (aligned)
 * - Other valid counts: balanced centered rows with equal card widths
 */
export function getTeamCardLayout<T>(teams: T[]): {
  columnsPerRow: number;
  rows: TeamCardRowLayout<T>[];
} {
  const count = teams.length;
  if (count === 0) {
    return { columnsPerRow: 2, rows: [] };
  }

  let rowSizes: number[];
  let columnsPerRow: number;

  switch (count) {
    case 1:
      rowSizes = [1];
      columnsPerRow = 2;
      break;
    case 2:
      rowSizes = [2];
      columnsPerRow = 2;
      break;
    case 3:
      rowSizes = [2, 1];
      columnsPerRow = 2;
      break;
    case 4:
      rowSizes = [2, 2];
      columnsPerRow = 2;
      break;
    case 5:
      rowSizes = [3, 2];
      columnsPerRow = 3;
      break;
    case 6:
      rowSizes = [3, 3];
      columnsPerRow = 3;
      break;
    default: {
      columnsPerRow = 3;
      const fullRows = Math.floor(count / 3);
      const remainder = count % 3;
      rowSizes = Array.from({ length: fullRows }, () => 3);
      if (remainder > 0) {
        rowSizes.push(remainder);
      }
      break;
    }
  }

  const rows: TeamCardRowLayout<T>[] = [];
  let cursor = 0;
  rowSizes.forEach((size, rowIndex) => {
    rows.push({
      rowIndex,
      items: teams.slice(cursor, cursor + size),
      columnsPerRow,
    });
    cursor += size;
  });

  return { columnsPerRow, rows };
}

/**
 * Returns Tailwind grid column classes for responsive team overview grids
 * (Teams & Squads, Auction Setup, Auction Dashboard) without hardcoding 5 columns.
 */
export function getResponsiveTeamGridClass(count: number): string {
  if (count <= 2) return 'grid-cols-1 sm:grid-cols-2';
  if (count === 3) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';
  if (count === 4) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4';
  if (count === 6) return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';
  return 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5';
}
