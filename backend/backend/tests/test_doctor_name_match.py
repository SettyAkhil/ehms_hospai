"""A doctor is found however the name is written: the nurse screen adds "Dr. " to every name, the server stores the bare name."""
import pytest

from tests.test_smartrx_api import owner_cursor  # noqa: F401  (fixture)


@pytest.fixture
def doctor(owner_cursor):
    owner_cursor.execute("DELETE FROM doctors WHERE doctor_name = 'Zztestdoc Nametest'")
    owner_cursor.execute("INSERT INTO doctors (doctor_name, username, hospital_id) VALUES ('Zztestdoc Nametest', 'zznametest', 1) RETURNING id")
    doc_id = owner_cursor.fetchone()[0]
    yield doc_id
    owner_cursor.execute("DELETE FROM doctors WHERE id = %s", (doc_id,))


@pytest.mark.parametrize("written", ["Zztestdoc Nametest", "Dr. Zztestdoc Nametest", "Dr Zztestdoc Nametest", "DR.  zztestdoc   nametest", "Dr. Dr Zztestdoc Nametest"])
def test_the_doctor_is_found_whatever_prefix_or_spacing_is_used(doctor, written):
    from services.doctor_availability_service import get_doctor_record
    record = get_doctor_record(written, hospital_id=1)
    assert record is not None and record["id"] == doctor


def test_a_different_name_is_still_not_found(doctor):
    from services.doctor_availability_service import get_doctor_record
    assert get_doctor_record("Dr. Zznobody Else", hospital_id=1) is None
    assert get_doctor_record("Zztestdoc", hospital_id=1) is None          # a partial name is not a match
