"""Downloads the chosen scores from the Mutopia Project (public domain or
Creative Commons) with their licence and maintainer.
usage: python3 -I songs/fetch.py <songs dir>"""
import urllib.request, re, html, json, sys, os, zipfile, io, time
from concurrent.futures import ThreadPoolExecutor
out = sys.argv[1]
# path on Mutopia (part of it) | name in the app | composer | group
PICK = """
fur_Elise_WoO59|Für Elise|Beethoven|Classics
O27/moonlight|Moonlight Sonata, 1st part|Beethoven|Classics
pathetique-2|Pathétique, slow part|Beethoven|Classics
LVB_Sonate_49no2_2|Sonata No. 20, Minuet|Beethoven|Classics
beethoven_fifth_op67|Symphony No. 5|Beethoven|Big show pieces
menuett_WoO82|Minuet in E-flat|Beethoven|Classics
KV331_3_RondoAllaTurca|Turkish March|Mozart|Classics
KV331_1_1_tema|Sonata in A, theme|Mozart|Classics
K545-1|Sonata Facile, 1st part|Mozart|Classics
K545-2|Sonata Facile, 2nd part|Mozart|Classics
KV397/Fantasia|Fantasia in D minor|Mozart|Big show pieces
wtk1-prelude1|Prelude in C|Bach|Classics
bach-invention-01|Invention No. 1|Bach|Classics
bach-invention-04|Invention No. 4|Bach|Classics
bach-invention-08|Invention No. 8|Bach|Classics
bach-invention-13|Invention No. 13|Bach|Classics
blue_danube|The Blue Danube|Strauss|Classics
waltz-op39-15|Waltz in A-flat|Brahms|Classics
debussy_Arabesque_1|Arabesque No. 1|Debussy|Dreamy
debussy_Ste_Bergamesq_Clair|Clair de Lune|Debussy|Dreamy
Dans_l_antre_du_roi|In the Hall of the Mountain King|Grieg|Classics
02-lamortdase|Åse's Death|Grieg|Dreamy
troldhaugen|Wedding Day at Troldhaugen|Grieg|Big show pieces
gymnopedie_1|Gymnopédie No. 1|Satie|Dreamy
gymnopedie_2|Gymnopédie No. 2|Satie|Dreamy
gymnopedie_3|Gymnopédie No. 3|Satie|Dreamy
Gnossienne/no_1|Gnossienne No. 1|Satie|Dreamy
Gnossienne/no_3|Gnossienne No. 3|Satie|Dreamy
chopin_nocturne_op9_n2|Nocturne in E-flat|Chopin|Dreamy
nocturne_in_e_minor|Nocturne in E minor|Chopin|Dreamy
Chop-28-4/|Prelude in E minor|Chopin|Dreamy
Chop-28-6|Prelude in B minor|Chopin|Dreamy
Chop-28-7|Prelude in A|Chopin|Dreamy
Chop-28-15|Raindrop Prelude|Chopin|Dreamy
Chop-28-20|Prelude in C minor|Chopin|Dreamy
chopin_valse_op64_no1|Minute Waltz|Chopin|Big show pieces
w10-h-moll|Waltz in B minor|Chopin|Classics
chopin_fantaisie-impromptu|Fantaisie-Impromptu|Chopin|Big show pieces
25EF-01|Candour|Burgmüller|Practice favourites
25EF-02|Arabesque|Burgmüller|Practice favourites
25EF-03|Pastorale|Burgmüller|Practice favourites
25EF-05|Innocence|Burgmüller|Practice favourites
25EF-10|Tender Flower|Burgmüller|Practice favourites
25EF-15|Ballade|Burgmüller|Practice favourites
SchumannOp15No01|Of Foreign Lands and Peoples|Schumann|Dreamy
SchumannOp15No07|Träumerei|Schumann|Dreamy
op68-01-melodie|Melody|Schumann|Practice favourites
op68-02-marche|Soldiers' March|Schumann|Practice favourites
cavalier-sauvage|The Wild Rider|Schumann|Practice favourites
gai-laboureur|The Happy Farmer|Schumann|Practice favourites
op68-11-sicilienne|Sicilienne|Schumann|Practice favourites
sonatine-1-allegro|Sonatina in C|Kuhlau|Practice favourites
O36/sonatina-1|Sonatina Op. 36 No. 1|Clementi|Practice favourites
O840/op840-1/|Melody No. 1|Czerny|Practice favourites
O840/op840-3/|Melody No. 3|Czerny|Practice favourites
O840/op840-5/|Melody No. 5|Czerny|Practice favourites
16OldFrenchSong|Old French Song|Tchaikovsky|Practice favourites
05MarchOfTheWoodenSoldiers|March of the Wooden Soldiers|Tchaikovsky|Practice favourites
01MorningPrayer|Morning Prayer|Tchaikovsky|Practice favourites
/entertainer|The Entertainer|Joplin|Ragtime and marches
/maple|Maple Leaf Rag|Joplin|Ragtime and marches
/winners|The Easy Winners|Joplin|Ragtime and marches
/solace|Solace|Joplin|Ragtime and marches
TheLibertyBell|The Liberty Bell|Sousa|Ragtime and marches
TheStarsAndStripes|The Stars and Stripes Forever|Sousa|Ragtime and marches
BizetG/prelude|Carmen, Prelude|Bizet|Big show pieces
Traviata_02|Brindisi from La Traviata|Verdi|Big show pieces
tambourin|Tambourin|Rameau|Classics
MomentsNo3|Moment Musical No. 3|Schubert|Classics
D733-1|Marche Militaire|Schubert|Ragtime and marches
rach-prelude-op3-no2|Prelude in C-sharp minor|Rachmaninoff|Big show pieces
liszt-consolation-no3|Consolation No. 3|Liszt|Dreamy
Gondellied-Op19-No6|Venetian Boat Song|Mendelssohn|Dreamy
french-suite-3|French Suite No. 3, Minuet|Bach|Game favourites
anna-magdalena-04|Minuet in G|Petzold|Classics
anna-magdalena-05|Minuet in G minor|Petzold|Classics
anna-magdalena-22|Musette|Bach|Classics
""".strip().split("\n")
U = "https://www.mutopiaproject.org/cgibin/"
def get(u):
    for k in range(3):
        try: return urllib.request.urlopen(u, timeout=40).read()
        except Exception as e: err = e; time.sleep(1 + 2 * k)
    raise err
pages = []
with ThreadPoolExecutor(5) as ex: pages = [p.decode("utf-8", "replace") for p in ex.map(lambda k: get(U + "make-table.cgi?Instrument=Piano&startat=%d" % k), range(0, 800, 10))]
items = []
for t in pages:
    for b in t.split('<table class="table-bordered result-table">')[1:]:
        m = re.search(r'href="([^"]+\.mid|[^"]+-mids\.zip)"', b); lic = re.search(r'legal\.html#[^"]*">([^<]+)<', b); i = re.search(r'piece-info\.cgi\?id=(\d+)', b)
        if m: items.append((m.group(1), lic and html.unescape(lic.group(1)), i and i.group(1)))
got = []
def job(line):
    part, name, by, group = line.split("|")
    hit = next((x for x in items if part in x[0]), None)
    if not hit: return f"not found: {part}"
    url, lic, pid = hit; data = get(url)
    info = re.sub(r"<[^>]+>", " ", get(U + "piece-info.cgi?id=" + pid).decode("utf-8", "replace")) if pid else ""
    who = re.search(r"Maintainer:?\s*([^\n]+)", html.unescape(info)); who = who.group(1).strip() if who else ""
    if url.endswith("zip"):
        z = zipfile.ZipFile(io.BytesIO(data)); n = sorted(x for x in z.namelist() if x.lower().endswith((".mid", ".midi")))
        pick = next((x for x in n if "menuet" in x.lower() or "minuet" in x.lower()), n[0]) if "Minuet" in name else n[0]; data = z.read(pick); url += "#" + pick
    sid = re.sub(r"[^a-z0-9]+", "-", (name + " " + by.split(",")[0]).lower().translate(str.maketrans("üéåöä", "ueaoa"))).strip("-")
    open(os.path.join(out, "midi", sid + ".mid"), "wb").write(data)
    got.append(dict(id=sid, name=name, by=by, group=group, source=url, licence=lic, typeset=who))
    return None
with ThreadPoolExecutor(4) as ex:
    for e in ex.map(job, PICK):
        if e: print(e)
order = {l.split("|")[1]: i for i, l in enumerate(PICK)}
got.sort(key=lambda g: order[g["name"]]); json.dump(got, open(os.path.join(out, "scores.json"), "w"), ensure_ascii=False, indent=1)
import collections; print(len(got), "scores", collections.Counter(g["licence"] for g in got)); print(got[0])
