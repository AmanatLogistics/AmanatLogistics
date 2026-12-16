import { one, q } from './db';
import { round2 } from './money';

interface CashBookAccount {
  id: number;
  name: string;
  currency: string;
}

interface CashBookEntry {
  id: number;
  account_id: number;
  entry_date: string;
  direction: 'in' | 'out';
  amount: number;
  description: string;
}

export function cashBookAccounts(ownerId: number): Promise<CashBookAccount[]> {
  return q('SELECT id, name, currency FROM office_cash_book_accounts WHERE owner_id = $1 ORDER BY name, currency, id', [ownerId]);
}

export async function createCashBookAccount(ownerId: number, name: string, currency: string, openingBalance: number) {
  return one<{ id: number }>(
    `INSERT INTO office_cash_book_accounts (owner_id, name, currency, opening_balance)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id`,
    [ownerId, name, currency, openingBalance],
  );
}

export function cashBookEntry(ownerId: number, id: number): Promise<CashBookEntry | null> {
  return one(
    `SELECT e.* FROM office_cash_book_entries e JOIN office_cash_book_accounts a ON a.id = e.account_id
     WHERE a.owner_id = $1 AND e.id = $2`,
    [ownerId, id],
  );
}

export function saveCashBookEntry(ownerId: number, entry: Omit<CashBookEntry, 'id'>, id: number | null) {
  const values = [ownerId, entry.account_id, entry.entry_date, entry.direction, entry.amount, entry.description];
  if (id === null) {
    return one<{ id: number }>(
      `INSERT INTO office_cash_book_entries (account_id, entry_date, direction, amount, description)
       SELECT id, $3, $4, $5, $6 FROM office_cash_book_accounts
       WHERE owner_id = $1 AND id = $2 RETURNING id`,
      values,
    );
  }
  return one<{ id: number }>(
    `UPDATE office_cash_book_entries e SET account_id = destination.id, entry_date = $3, direction = $4,
                                          amount = $5, description = $6
     FROM office_cash_book_accounts original, office_cash_book_accounts destination
     WHERE e.id = $7 AND original.id = e.account_id AND original.owner_id = $1
       AND destination.id = $2 AND destination.owner_id = $1
     RETURNING e.id`,
    [...values, id],
  );
}

export async function dailyCashBook(ownerId: number, date: string, accountId: number | null) {
  const accounts = await q<CashBookAccount & { opening: number; entries: CashBookEntry[] }>(
    `SELECT a.id, a.name, a.currency,
            a.opening_balance + COALESCE(SUM(CASE WHEN e.direction = 'in' THEN e.amount ELSE -e.amount END)
              FILTER (WHERE e.entry_date < $2), 0) AS opening,
            COALESCE(json_agg(e ORDER BY e.id) FILTER (WHERE e.entry_date = $2), '[]'::json) AS entries
     FROM office_cash_book_accounts a
     LEFT JOIN office_cash_book_entries e ON e.account_id = a.id AND e.entry_date <= $2
     WHERE a.owner_id = $1 AND ($3::int IS NULL OR a.id = $3)
     GROUP BY a.id ORDER BY a.name, a.currency, a.id`,
    [ownerId, date, accountId],
  );

  return accounts.map(({ entries, ...account }) => {
    let totalIn = 0;
    let totalOut = 0;
    const lines = entries.map((entry) => {
      if (entry.direction === 'in') totalIn = round2(totalIn + entry.amount);
      else totalOut = round2(totalOut + entry.amount);
      return { ...entry, balance: round2(account.opening + totalIn - totalOut) };
    });
    return { ...account, totalIn, totalOut, closing: round2(account.opening + totalIn - totalOut), lines };
  });
}
