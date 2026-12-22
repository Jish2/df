# work — Hex voice dictation specifics.
#
# The module (modules/darwin/hex.nix) is fleet-wide and generic; this file is
# the per-machine data it consumes: the cask itself stays in the homebrew list
# in ./default.nix, and the paste-time corrections live here.
#
# Corrections are whole-phrase, case-insensitive swaps merged into Hex's Global
# mode at activation; rules added by hand in Hex survive a rebuild. Verify with:
#   hex settings get dictation_processing.default_mode
#
# Almost everything belongs in the vocabulary first: a `sounds_like` spelling
# returns rank 0.0 before any length check, so short terms work once the miss is
# spelled out. `rank_of()`'s 5-letter floor and 2x length ratio govern only the
# fuzzy path. Keep this list for joins and splits where word-boundary matching
# defeats the vocabulary path.
{
  fleet.hex.enable = true;

  fleet.hex.vocabulary = [
    # Codex (OpenAI's CLI) is heard as the ordinary word "codecs". An exact
    # spelling resolves before Parakeet's length check, so this is enough.
    {
      term = "Codex";
      sounds_like = [ "codecs" ];
    }
    # osascript: heard split as "OSA script" / "OSIS script" (history ids
    # 4353/4354). Exact sounds-like spellings resolve before any split words.
    {
      term = "osascript";
      sounds_like = [
        "osa script"
        "osis script"
        "oh ess a script"
        "oh s a script"
        "o s a script"
      ];
    }
    # AGENTS.MD: only the forms that clearly mean the filename. "agent
    # markdown" is deliberately left alone — that is ordinary prose.
    {
      term = "AGENTS.MD";
      sounds_like = [
        "agent md"
        "agents md"
        "agents dot md"
        "agent dot md"
        "agents m d"
        "agent m d"
      ];
    }
  ];

  fleet.hex.corrections = [
    {
      matched_phrase = "remind cuddle";
      output = "remindctl";
    }
    {
      matched_phrase = "remind ctl";
      output = "remindctl";
    }
    {
      matched_phrase = "remind cuttle";
      output = "remindctl";
    }
    {
      matched_phrase = "yeah dum";
      output = "yadm";
    }
    {
      matched_phrase = "yad m";
      output = "yadm";
    }
    {
      matched_phrase = "yadam";
      output = "yadm";
    }
    {
      matched_phrase = "yeah dumb";
      output = "yadm";
    }
    # Parakeet also drops yadm to one syllable, which comes out as the ordinary
    # word "atom" (id 3160, "fix the atom to be on main") or "Adam" (id 2723,
    # "Did you Adam commit this?"). Across a week of transcripts those are the
    # only occurrences of either word, so the bare "atom" swap is safe: word
    # boundaries keep it out of "atomic" and "atoms". "Adam" stays phrase-scoped
    # instead, because Adam Fenton is a real name in the vocabulary and a bare
    # swap would paste "yadm Fenton".
    {
      matched_phrase = "atom";
      output = "yadm";
    }
    {
      matched_phrase = "you adam commit";
      output = "you yadm commit";
    }
    # The same drop with the trailing m carried into the next word: "YATOM"
    # (ids 3129/3130, "commit it using YATOM? Is my YATOM branch?").
    # David Lu (not Liu): Parakeet hears the name as "liu"/"lou" and the
    # vocabulary term alone does not always win, so pin the swap too.
    {
      matched_phrase = "david liu";
      output = "David Lu";
    }
    {
      matched_phrase = "david lou";
      output = "David Lu";
    }
    {
      matched_phrase = "david loo";
      output = "David Lu";
    }
    {
      matched_phrase = "david l u";
      output = "David Lu";
    }
    {
      matched_phrase = "david lue";
      output = "David Lu";
    }
    # jgoon: heard as "jagoon". Also a vocabulary term with that spelling; the
    # swap is what actually guarantees the paste.
    {
      matched_phrase = "jagoon";
      output = "jgoon";
    }
    # Observed join (id 289): "Venmoselle" for "Venmo Zelle".
    {
      matched_phrase = "venmoselle";
      output = "Venmo Zelle";
    }
    # Observed (id 447): "NT3 code" for "T3 code".
    {
      matched_phrase = "nt3 code";
      output = "T3 code";
    }
    # tau (the personal Pi install): heard as "Tao" (id 706, "skills with
    # Tao"), and as "tile" in front of "config" (ids 1165/1166, "my tile
    # config", "is 6.2 salt in my tile config"). The "tile" swap is pinned to
    # the phrase because "tile" on its own is a real word.
    {
      matched_phrase = "tao";
      output = "tau";
    }
    {
      matched_phrase = "tile config";
      output = "tau config";
    }
    # yadm (the dotfiles tool, and this repo's `~`): Parakeet renders it
    # inconsistently because it scores the word so poorly. The spellings above
    # are the ones it can be told exactly; these are the shapes it rounds off
    # past that — "YATOM" (ids 3129/3130, "commit it using YATOM?"), the "L"
    # ending (id 3153 "YATL branch"), and the "T" (id 3186 "add it to the YATO").
    #
    # Matching is whole-word, case-insensitive, and longest-phrase-wins, so order
    # in this list is irrelevant and "yatom" cannot be clipped by "yato".
    {
      matched_phrase = "yatom";
      output = "yadm";
    }
    {
      matched_phrase = "yatl";
      output = "yadm";
    }
    {
      matched_phrase = "yato";
      output = "yadm";
    }
  ];
}
