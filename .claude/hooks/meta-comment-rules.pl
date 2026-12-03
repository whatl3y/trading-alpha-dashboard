#!/usr/bin/env perl
# Classifier behind check-meta-comments.sh.
#
# stdin:  one row per candidate line, `path:lineno:text` (lineno is the line's number in the
#         file, `+` when the row has none, `0` with text `filename` for a destination filename
#         check). Rows that are consecutive lines of one file share block-comment state.
# stdout: offending rows as `path:lineno: [rule] text`, one per hit.
# exit:   always 0; the caller decides what a hit means.
#
# A code comment or test label may say what the code does and why it is shaped that way. It may
# not say how the code came to be: which audit found the gap, which plan, task, batch or decision
# asked for it, which review round touched it, or which agent wrote it. That history belongs in
# docs/, and git history keeps the rest. docs/reference/CODE-COMMENTS.md states the policy.
use strict;
use warnings;
use utf8;
binmode STDIN,  ':encoding(UTF-8)';
binmode STDOUT, ':encoding(UTF-8)';

# Files whose numbered `§N` sections are code structure (a test script's own sections), not the
# sections of a plan. Everything else treats a bare § as a document section reference.
my $TEST_FILE = qr{(?:Test|test|Check|check|[Ff]ixtures)\.(?:ts|tsx|mjs|js|sql)$|/scripts/};

# Documents code may point at: the stable reference docs and the legal texts. Plans, specs,
# decision logs and audit reports under docs/plans are not on this list.
my $ROOT = $ENV{META_COMMENT_REPO_ROOT} // '.';
my @reference_docs = map { m{([^/]+)$} ? quotemeta($1) : () }
    glob("$ROOT/docs/reference/*.md"), glob("$ROOT/docs/legal/*.md");
my $REFERENCE_DOC = @reference_docs ? '\b(?:' . join('|', @reference_docs) . ')\b' : '(?!)';

# The browser gate (apps/pulse/scripts/uiRuntimeCheck.mjs and its SQL fixtures) names its
# verdict groups, step ids and fixture rows after the audit findings they were built for, and
# docs/reference/UI-RUNTIME-CHECK.md, the capture runbook and the sweep drivers key on those
# exact strings. They are that tool's vocabulary, not provenance, so they are allowed there.
my $BROWSER_GATE_FILE = qr{apps/pulse/scripts/uiRuntimeCheck\.(?:mjs|fixtures\.sql)$};
my @BROWSER_GATE_ALLOW = (
    qr{\bF-(?:01|2[0-2])(?:\.\d+[a-z]?)?\b},                      # verdict names and step ids
    qr{\b(?:COPY|ADD-PROV|SEND-NOW|PRE|GLOBAL)\.\d+[a-z]?\b},
    qr{\bFB-?14\b[\w -]*},                                         # fixture campaign names
    qr{\bfb14-[\w-]+|\bFB14-[\w-]+|\bPNfb14\w*},                   # fixture slug, external ids, SID
);

# Tokens that look like references but are functional. Removed from the text before matching.
my @ALLOW = (
    qr{docs/(?:reference|legal)/[\w./-]+},                        # stable reference docs, by path
    qr{$REFERENCE_DOC},                                           # or by their own name
    qr{['"][A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*\.md['"]},                 # a filename the code opens
    qr{\bREADME(?:\.md)?\b},
    qr{\bai-generated-content\b}i,                                 # the Terms page anchor the landing guard checks
    qr{\b(?:RFC|BCP|ISO|IEEE)\s+[\d.:-]+\s*§\s*[\w.()'"-]*},         # standards citations
    qr{\b(?:3GPP\s+TS|GSM|ETSI\s+TS|ITU-T)\s+[\d.]+\s*§\s*[\d.]*},
    qr{'[^'\n]*§[^'\n]*'},                                          # the § character as data (a character table)
    # US visa categories, including a list that ends in J-1 (`(H-1B, J-1)`); a lone `(J-1)` or
    # `J-1:` is an id.
    qr{\bH-1B\b(?:\s*(?:[,/]|\bor\b|\band\b)\s*J-1\b)?|\bJ-1\b(?![):])},
    qr{\bOpus\s*5\.[x\d]+\s*[,/]\s*Fable\b},                         # the Anthropic model family, beside its siblings
    qr{\b(?:ECMAScript|ECMA-\d+|WHATWG|W3C|HTML|CSS|DOM|Fetch|URL|HTTP|WCAG)\s*(?:\d[\d.]*)?\s*§\s*[\w.()'"-]*},
    qr{\b(?:\d+\s+)?(?:CFR|U\.?S\.?C\.?)\s*§+\s*[\w.()-]*},          # legal citations
    qr{\b(?:Privacy(?:\s+Policy)?|Terms(?:\s+of\s+Service)?|Policy|Agreement|TCPA|CTIA|GDPR|CCPA|HIPAA|CAN-SPAM)\s*§\s*[\w.()'"-]*},
    qr{\b[\w:-]*[Tt]est(?:\.(?:ts|tsx|mjs|js))?`?(?:'s)?\s*§\s*[\w.()']*},   # cross-refs into a test script's sections
    qr{\btest:[\w-]+\s*§\s*[\w.()']*},                              # `test:ai-reply-replay §6b`
);

# Lines on which the comment-only rules apply: comment syntax, a line inside a block comment
# (see @BLOCK_SYNTAX), or a test label call (and every line of a shell script, see below).
my $CTX =qr{//|/\*|\*/|^\s*\*(?:\s|$)|^\s*#|\s#\s|(?:^|\s)--\s|<!--|\{/\*|\b(?:section|run|test|it|describe|check|step|suite)\(};
# In a test file, printed section titles and assertion messages are test labels too.
my $TEST_CTX = qr{\bconsole\.log\(|\bassert\w*(?:\.\w+)*\(};

# Block comments that span lines. A continuation line inside /* ... */ or <!-- ... --> often has
# no comment syntax of its own (the usual CSS and HTML style), so the open-block state carries
# from one row to the next while the rows are consecutive lines of the same file. Markers inside
# a quoted string or after a line comment do not count. Shell, YAML, Dockerfiles and the other
# formats have no block comments (`/*` there is a glob), so they are not tracked.
# Known gap: quote state does not carry from one line to the next. A `/*` on a continuation line
# of a multi-line template literal opens a block that is not there, and an apostrophe in JSX
# text (`<p>Don't</p>{/* ...`) reads as an open string, so that block is never seen.
#   blocks: [open, close] pairs; line: the line-comment marker; quotes: string delimiters;
#   regex: the language has /.../ literals.
my @BLOCK_SYNTAX = (
    [ qr{\.(?:ts|tsx|js|jsx|mjs|cjs)$}, { blocks => [ [ '/*', '*/' ] ], line => '//', quotes => q{'"`}, regex => 1 } ],
    [ qr{\.scss$},                      { blocks => [ [ '/*', '*/' ] ], line => '//', quotes => q{'"} } ],
    [ qr{\.css$},                       { blocks => [ [ '/*', '*/' ] ], line => undef, quotes => q{'"} } ],
    [ qr{\.sql$},                       { blocks => [ [ '/*', '*/' ] ], line => '--', quotes => q{'"} } ],
    # HTML text is full of apostrophes, so only double-quoted attribute values count as strings.
    [ qr{\.html?$},                     { blocks => [ [ '<!--', '-->' ], [ '/*', '*/' ] ], line => undef, quotes => q{"} } ],
    [ qr{\.xml$},                       { blocks => [ [ '<!--', '-->' ] ], line => undef, quotes => q{"} } ],
);

sub block_syntax {
    my ($path) = @_;
    for my $entry (@BLOCK_SYNTAX) { return $entry->[1] if $path =~ $entry->[0] }
    return undef;
}

# Walks one line and returns the close marker of the block comment still open at its end, or ''
# when none is. $close is the marker of the block open at the start of the line ('' for none).
sub block_state_after {
    my ($text, $syn, $close) = @_;
    # $last: the previous non-blank character outside strings and comments.
    my ($i, $n, $quote, $last) = (0, length $text, '', '');
    CHAR: while ($i < $n) {
        if ($close ne '') {
            my $at = index $text, $close, $i;
            return $close if $at < 0;
            $i = $at + length $close;
            $close = '';
            next CHAR;
        }
        my $c = substr $text, $i, 1;
        if ($quote ne '') {
            if ($c eq '\\') { $i += 2; next CHAR }
            $quote = '' if $c eq $quote;
            $i++;
            next CHAR;
        }
        if (index($syn->{quotes}, $c) >= 0) { $quote = $c; $i++; $last = $c; next CHAR }
        return '' if defined $syn->{line} && substr($text, $i, length $syn->{line}) eq $syn->{line};
        for my $pair (@{ $syn->{blocks} }) {
            my ($open, $end) = @$pair;
            next unless substr($text, $i, length $open) eq $open;
            $close = $end;
            $i += length $open;
            next CHAR;
        }
        # A JavaScript regex literal (`.replace(/\/*$/, '/')`) can hold a `/*` that opens nothing.
        # A slash where an operand is expected starts one; skip to its closing slash.
        if ($syn->{regex} && $c eq '/' && $last =~ m#^(?:|[(,=:\[!&|?{};+\-*%<>~^])$#) {
            my ($j, $in_class) = ($i + 1, 0);
            while ($j < $n) {
                my $d = substr $text, $j, 1;
                if    ($d eq '\\')               { $j += 2; next }
                elsif ($d eq '[')                { $in_class = 1 }
                elsif ($d eq ']')                { $in_class = 0 }
                elsif ($d eq '/' && !$in_class)  { last }
                $j++;
            }
            if ($j < $n) { $i = $j + 1; $last = '/'; next CHAR }
        }
        $last = $c unless $c =~ /\s/;
        $i++;
    }
    return $close;
}

# [rule, regex, scope, target]. scope: 'any' (strings and identifiers too) or 'comment'.
# target: 'raw' matches the original text, 'stripped' the text after @ALLOW (default).
my @RULES = (
    # Plans, specs, decisions, task lists, audit reports: documents about the work, not the code.
    [ 'plan-doc',      qr{docs/plans/}i,                                                        'any' ],
    [ 'plan-doc',      qr{\.spec\.md\b|\b[A-Z][\w-]*\.spec\s*(?:§|\(|section\b)}i,                 'any' ],
    [ 'plan-doc',      qr{\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*\.md\b},                                'any' ],
    [ 'plan-doc',      qr{\b(?:plan|roadmap|spec|design|decisions?|tasks?|program|handoff|claude|agents)\.md\b}i, 'any' ],
    [ 'doc-section',   qr{\b(?:spec|plan|program|conventions|decisions?|design(?:\s+spec)?|report|audit)\s*§}i, 'any', 'raw' ],
    [ 'doc-section',   qr{\bprogram\s+§?\s*\d+\s+question\b}i,                                   'any' ],
    [ 'doc-section',   qr{§\s*\(?[A-Za-z]\b},                                                    'any' ],
    [ 'doc-section',   qr{§\s*(?:\d|\()},                                                        'any' ],

    # The review process: who looked, in which round.
    [ 'review-ref',    qr{\b(?:Fable|Codex|Claude\s+Code|subagents?|ultracode)\b},               'any' ],
    [ 'review-ref',    qr{\bre-?reviews?\b|\bfix[- ]rounds?\b|\bfix[- ]pass(?:es)?\b|\breview[- ](?:pass|fix|finding|round)s?\b|\bfinal\s+sweep\b|\bsmoke\s+X\d\b}i, 'any' ],
    [ 'audit-ref',     qr{\bstage[- ]?[12](?:[- ]landing)?[- ](?:audit|review)\b|\b(?:landing|platform|security|handoff-trigger|fable|codex)[- ]+(?:audit|review)\b|\bcode\s+review\b}i, 'any' ],
    [ 'audit-ref',     qr{\baudit(?:'s\b|\s+(?:FB|F|CR|SR|R\d|batch|stage|report|findings?|rounds?|run|package|20\d\d-\d\d)\b|\s*§)}i, 'any' ],
    [ 'audit-ref',     qr{\b(?:security|audit)\s+run-?\s?\d\b}i,                                 'any' ],
    [ 'audit-ref',     qr{\(audit\)}i,                                                           'any' ],
    [ 'finding-ref',   qr{\b(?:review|audit|security|codex|fable|verifier|refuter)\s+findings?\b}i, 'any' ],
    [ 'finding-ref',   qr{\bfindings?\s+(?:[A-Z]{1,4}-?\d|\d{1,2}\b|R\d)}i,                     'comment' ],

    # Identifiers from audit reports, specs and task boards.
    [ 'finding-id',    qr{\bFB-L?\d{1,2}[a-z]?\d?\b},                                            'any' ],
    [ 'finding-id',    qr{\bF-\d{2}\b|\bF-A\d\b},                                                'any' ],
    [ 'finding-id',    qr{\b(?:CR|SR|AUD|OC|QA)-\d{1,3}\b},                                      'any' ],
    [ 'finding-id',    qr{\bR\d-[A-Z]+(?:-[A-Z]+)*-\d+\b},                                       'any' ],
    [ 'finding-id',    qr{\b[A-Z]-[A-Z]+-[HML]-\d+\b},                                           'any' ],
    [ 'finding-id',    qr{\bJ-(?:ADV|RV)-?[A-Z]?\d+\b},                                          'any' ],
    [ 'finding-id',    qr{\bA[MD]-[A-Z]?\d+\b|\bJ-\d{1,2}\b},                                    'any' ],
    [ 'finding-id',    qr{\b[HMLC]-\d{1,2}\b|\bWS-[A-Z]\d*\b},                                   'comment' ],
    # `(D13)`, `(D14.2)`, `(D7 — ...`, `(D3: ...`, `(D9 look-ahead`: a colon, a closing
    # parenthesis, an en or em dash, or a word follows the number. A bare `D9` is too often a
    # variable name, and so is a parenthesised one followed by an operator or a TypeScript
    # keyword: `(D1 > 0)`, `(D1 * D2)`, `(D1 as number)`.
    [ 'decision-id',   qr{(?:^|[\s,;])\(D\d{1,2}(?:\.\d+)?(?=[:)]|\s*[\x{2013}\x{2014}]|\s+(?!(?:as|in|instanceof|satisfies)\b)[A-Za-z])}, 'any' ],
    [ 'decision-id',   qr{\bD-\d{1,2}\b|\bD\d{1,2}\s*/\s*D\d{1,2}\b},                            'any' ],
    [ 'decision-id',   qr{\bdecisions?\s+D?-?\d{1,2}\b}i,                                        'comment' ],
    [ 'task-id',       qr{\b(?:launch[- ])?tasks?\s+[A-Z]{1,2}-?\d{1,2}[a-z]?\b}i,                'any' ],
    [ 'task-id',       qr{\b[A-Z]\d{1,2}\s+spec\b},                                              'any' ],
    [ 'task-id',       qr{\b(?:batch|lane)\s+[A-J]\b|\bbatch\s+(?:FB-|\d)},                      'comment' ],
    [ 'task-id',       qr{\bwaves?\s+\d\b}i,                                                     'comment' ],
    # `request 13` before punctuation, a quote, a comment close, the end of the line or a plan
    # word. A slash counts only when no letter follows it, so a rate (`requests 30/min`) is clean.
    [ 'task-id',       qr{\brequests?\s+\d{1,2}[a-z]?\b(?=\s*(?:[,;:)\]—–'"`-]|\.(?!\d)|/(?![a-z])|\*/|$|\s+(?:post-launch|Stage|Phase|item|task|and|or|screenshots|of\s+the)\b))}i, 'any' ],
    [ 'task-id',       qr{\brounds?\s+\d(?:'s)?\b(?!\s*(?:decimal|dp\b|places|digits|trip))}i,     'comment' ],
    [ 'task-id',       qr{\bStage\s+[A-C]\b|\bPhase\s+[A-C]\b|\b(?:Lists|dashboard)\s+Phase\s+\d\b}, 'comment' ],
    [ 'task-id',       qr{\b(?:plan|implementation|rollout|migration)\s+phase\s+\d+\b}i,          'comment' ],

    # Process language: who asked, what it was like before.
    [ 'process-note',  qr{\bper\s+the\s+(?:plan|roadmap|spec|audit|decision|program|reviewer)\b|\bper\s+(?:roadmap|spec|audit|decision|reviewer)\b}i, 'comment' ],
    [ 'process-note',  qr{\b(?:master|action|launch|rollout|readiness|remediation)\s+plan\b}i,    'comment' ],
    [ 'process-note',  qr{\bper\s+(?:the\s+)?(?:user|owner)(?:'s)?\s+(?:request|instruction|ask|decision|direction)\b}i, 'comment' ],
    [ 'process-note',  qr{\bproduct\s+owner\b|\b(?:owner|PO)\s+decision|\((?:owner|PO),?\s*20\d\d-}i, 'comment' ],
    [ 'process-note',  qr{\bverifier\s+V\d\b|\brefut(?:e|ed|es|ation)\b|\bPoC\b|\b(?:RED|GREEN)\s+(?:before|after)\b|\bresidual\s+[A-Z]-?\d|\bcorrectness\s+(?:minor|major)\b}, 'comment' ],
    [ 'process-note',  qr{\bissues?\s*#\d+|\bPRs?\s*#\d+|\bpull\s+request\b|github\.com/\S+/(?:issues|pull)/\d+}i, 'any' ],
    [ 'process-note',  qr{\b(?:known\s+issues?|key\s+fix|fix\s+(?:applied|verified)|(?:before|after)\s+(?:the\s+)?fix|as\s+requested|as\s+discussed)\b}i, 'comment' ],
    # Git's HEAD as the baseline a line was copied from or compared with. A possessive followed
    # by request, response, tree, commit or SHA is git or HTTP wording, and a noun followed by a
    # file extension or a slash is a path argument (`git log HEAD version.txt`).
    [ 'process-note',  qr{\bHEAD(?:['\x{2019}]s(?!\s+(?:requests?|responses?|trees?|commits?|SHAs?|shas?)\b)\b|\s+(?:version|text|statements?|predicates?|flags|shape|wrote|writes|had|did|sent|read)\b(?!\.\w|/))|\b(?:as\s+of|identical\s+to|same\s+as|exactly\s+as)\s+HEAD\b}, 'comment' ],
    # Change history. Kept narrow: a bare "used to" is also the passive "is used to drive" or
    # "the token used to claim the job", and "as before the reopen" orders two steps of a test.
    [ 'process-note',  qr{\bthis\s+comment\s+used\s+to\b|\b(?:it|this|that)\s+used\s+to\s+claim\b|\bas\s+before\s*(?:[.,;:)'"`\x{2014}\x{2013}\x{2500}]|$)}i, 'comment' ],
    # A commit hash names the change that produced the line; git blame already knows it. The
    # hash needs a letter, so a count (`commits 1000000 rows`) is clean.
    [ 'commit-hash',   qr{\bcommits?\s+(?=[0-9]*[a-f])[0-9a-f]{7,40}\b}i,                         'any' ],
);

# Destination filenames named after a finding or a review round.
my $FILENAME = qr{(?:FB-?\d|\bF-\d\d|[Ff]ix[Rr]ound|[Rr]ound\d|Fable|Codex|Finding|Audit20\d\d|Review20\d\d)};

# Block-comment state of the previous row: its path, its line number and the close marker of the
# block still open after it ('' for none).
my ($prev_path, $prev_ln, $open_block) = ('', '', '');

while (my $row = <STDIN>) {
    chomp $row;
    next if $row eq '';
    my ($path, $ln, $text) = split /:/, $row, 3;
    next unless defined $text;

    if ($ln eq '0' && $text eq 'filename') {
        my ($base) = $path =~ m{([^/]+)$};
        print "$path:0: [filename] $base\n" if defined $base && $base =~ $FILENAME;
        ($prev_path, $prev_ln, $open_block) = ('', '', '');
        next;
    }

    # The open block carries over only to the next line of the same file.
    my $next_line = $path eq $prev_path
        && (($ln =~ /^\d+$/ && $prev_ln =~ /^\d+$/ && $ln == $prev_ln + 1) || ($ln eq '+' && $prev_ln eq '+'));
    $open_block = '' unless $next_line;
    my $in_block = $open_block ne '';
    my $syn = block_syntax($path);
    $open_block = $syn ? block_state_after($text, $syn, $open_block) : '';
    ($prev_path, $prev_ln) = ($path, $ln);

    my $stripped = $text;
    $stripped =~ s/$_//g for @ALLOW;
    if ($path =~ $BROWSER_GATE_FILE) { $stripped =~ s/$_//g for @BROWSER_GATE_ALLOW }
    # In a test script a § is one of its own numbered sections or a literal character under
    # test; only a lettered section (§C, §(d)) still points at a document.
    $stripped =~ s/§(?!\s*\(?[A-Za-z]\b)//g if $path =~ $TEST_FILE;
    # A shell script is operator text and commands throughout (echo lines, heredoc checklists),
    # so the comment-only rules apply to every line of it.
    my $in_comment = $in_block || $text =~ $CTX || $path =~ /\.sh$/ || ($path =~ $TEST_FILE && $text =~ $TEST_CTX);

    my %seen;
    for my $rule (@RULES) {
        my ($name, $re, $scope, $target) = @$rule;
        next if $scope eq 'comment' && !$in_comment;
        my $subject = (defined $target && $target eq 'raw') ? $text : $stripped;
        next unless $subject =~ $re;
        next if $seen{$name}++;
        print "$path:$ln: [$name] $text\n";
    }
}
