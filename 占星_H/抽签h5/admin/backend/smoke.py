"""Run only as a one-shot process in the isolated reader. Never serve test credentials."""
from io import BytesIO
from zipfile import ZipFile
from xml.etree import ElementTree
from statistics_lots import Selection, query, snapshot, UNITS, VIEWS
from worker import database
from workbook import workbook
from sessions import Sessions


def check():
    Sessions.load()
    with snapshot(database()) as db:
        for view in VIEWS:
            for unit in UNITS:
                f = Selection.parse({'view': view, 'unit': unit})
                result = query(db, f, False)
                assert result['periods'] and result['generated']
                if view == 'line':
                    parts = ('returnOffers', 'paidOffers', 'stayedOffers', 'reopenedOffers', 'otherOffers')
                    for group in ('periods', 'sources', 'platforms', 'systems'):
                        for key in ('offers', *parts):
                            assert sum(row[key] for row in result[group]) == result['summary'][key]
                    assert sum(result['summary'][key] for key in parts) == result['summary']['offers']
                export = query(db, f, True, stream=True)
                assert export['summary'] == result['summary']
                binary = workbook(export, f)
                with ZipFile(BytesIO(binary)) as archive:
                    assert not archive.testzip()
                    book = ElementTree.fromstring(archive.read('xl/workbook.xml'))
                    assert len(book.findall('.//{*}sheet')) > 0
    print('Verified read-only summaries and XLSX for all views and periods.')


if __name__ == '__main__':
    check()
