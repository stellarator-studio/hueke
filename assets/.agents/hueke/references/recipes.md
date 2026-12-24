# Recipes

Entries for common situations, in the canonical form. Account names are examples: use the ones the ledger already has. These entries assume the root `account-root Bank asset`, `NTD` with precision 0 and `USD` and `JPY` declared, and the obligation accounts `Assets:Receivable` and `Liabilities:Payable`.

## Everyday spending

Paid in cash; the cash amount is left out and filled in:

```hueke
2026-10-12 "Lunch" @seven
    Expenses:Food  180 NTD
    Assets:Cash
```

Paid by card, which posts two days later:

```hueke
2026-10-12 "Bookstore"
    Expenses:Books           500 NTD
    Liabilities:CreditCard  -500 NTD [2026-10-14]
```

A receipt with items:

```hueke
2026-10-15 "Supermarket"
    Expenses:Groceries  245 NTD
        - Apples  2 kg = 120 NTD
        - Black tea  1 * 45 NTD = 45 NTD
        - Bread  = 80 NTD
    Liabilities:CreditCard
```

Several categories in one payment:

```hueke
2026-10-18 "Department store"
    Expenses:Clothing  1,200 NTD
    Expenses:Household   380 NTD
    Liabilities:CreditCard
```

## Moving money between the user's own accounts

```hueke
2026-10-20 "Cash withdrawal"
    Assets:Cash     3,000 NTD
    Bank:Checking  -3,000 NTD
```

## Income

Salary for October, paid on 5 November; the accounting time puts it in October:

```hueke
2026-11-05=2026-10 "Salary"
    Bank:Checking  52,000 NTD
    Income:Salary
```

## Foreign currency

Spent in JPY, charged in NTD on the card:

```hueke
2026-10-21T19:30[Asia/Tokyo] "Ramen"
    Expenses:Food          1,200 JPY @@ 260 NTD
    Liabilities:CreditCard  -260 NTD
```

Buying currency at a rate:

```hueke
2026-10-22 "Buy USD"
    Bank:USD          100 USD @ 32.1 NTD
    Bank:Checking  -3,210 NTD
```

## Lending and getting paid back

The user paid 1,000 NTD for lunch, 400 NTD of it NAT's:

```hueke
2026-10-11 %lunch-1011 "Lunch" @starbucks
    Expenses:Food                 600 NTD
    Assets:Receivable:lunch-1011  400 NTD @NAT
    Assets:Cash                -1,000 NTD

2026-10-20 "NAT pays back"
    Bank:Checking                  400 NTD
    Assets:Receivable:lunch-1011  -400 NTD
```

A bill split with two friends, each followed separately:

```hueke
2026-10-13 "Dinner"
    Expenses:Food                      400 NTD
    Assets:Receivable:dinner-1013-amy  400 NTD @AMY
    Assets:Receivable:dinner-1013-bob  400 NTD @BOB
    Assets:Cash                     -1,200 NTD
```

Someone else paid for the user:

```hueke
2026-10-14 "Movie, AMY paid"
    Expenses:Entertainment           350 NTD
    Liabilities:Payable:movie-1014  -350 NTD @AMY

2026-10-25 "Pay AMY back"
    Liabilities:Payable:movie-1014  350 NTD
    Bank:Checking                  -350 NTD
```

Writing off what will not be paid back: the padding, written after `pad`, is the amount taken off the obligation:

```hueke
2026-12-31 balance Assets:Receivable:dinner-1013-bob 0 NTD pad -400 NTD -> Expenses:WriteOff
```

Check with `hueke obligations --file … --name`.

## Refunds and corrections

A refund is a new transaction naming the original by its anchor:

```hueke
2026-10-12 %headphones "Headphones"
    Expenses:Electronics     2,990 NTD
    Liabilities:CreditCard  -2,990 NTD

2026-10-19 "Headphones returned" #refund:headphones
    Liabilities:CreditCard  2,990 NTD
    Expenses:Electronics   -2,990 NTD
```

A wrong record is cancelled with `#`, in place of any `*` or `!`, and written again; the cancelled one stays and counts for nothing. Remove `*` from its postings, and move its anchor, if it has one, to the new record:

```hueke
2026-10-16 # "Taxi"
    Expenses:Transport  850 NTD
    Assets:Cash

2026-10-16 "Taxi"
    Expenses:Transport  580 NTD
    Assets:Cash
```

## Planned records

A payment expected later: `!` after the date. It counts once the `!` is removed, on the day it happens.

```hueke
2026-11-30 ! "Insurance premium"
    Expenses:Insurance  12,000 NTD
    Bank:Checking
```

## A trip or project

Group its records with a primary tag; an empty transaction defining the anchor holds its details:

```hueke
2026-10-18 %tokyo-trip "Tokyo trip"
    ;; budget: 60000 NTD

2026-10-19 "Hotel" ^tokyo-trip
    Expenses:Travel:Lodging  24,000 NTD
    Liabilities:CreditCard
```

`hueke group '^tokyo-trip' --file …` lists them; `hueke balance Expenses --primary tokyo-trip --file …` totals them.

## Card statements and reconciliation

Statements need the card's account declared with an anchor and a `statement` (see [syntax.md](syntax.md), "Card statements (billing cycles)"). Without them, write only the Balance, and the payment without its tag.

The statement closes; the closing transaction and a Balance record it:

```hueke
2026-10-25 %card/2026-10 "October statement"
    ;; document: statements/card-2026-10.pdf

2026-10-25 balance Liabilities:CreditCard -3,200 NTD
```

The payment names the statement:

```hueke
2026-11-05 "Card payment" #statement:card/2026-10
    Liabilities:CreditCard  3,200 NTD
    Bank:Checking          -3,200 NTD
```

After checking postings against a statement, mark them cleared: `*` after the date for the whole transaction, or before one posting's account:

```hueke
2026-10-12 * "Bookstore"
    Expenses:Books           500 NTD
    Liabilities:CreditCard  -500 NTD [2026-10-14]

2026-10-15 "Supermarket"
    Expenses:Groceries         245 NTD
    * Liabilities:CreditCard  -245 NTD
```

Check with `hueke periods card --file … --at <today>` and `hueke reconcile Liabilities:CreditCard --file … --at <today>`.
