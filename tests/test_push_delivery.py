import threading
import pytest
from takt_push_delivery import PushDeliveryPool


def test_provider_workers_and_pending_work_are_bounded_without_losing_jobs():
    pool = PushDeliveryPool(workers=2, capacity=3)
    release = threading.Event()
    both_started = threading.Event()
    submitted = threading.Event()
    started = []
    lock = threading.Lock()

    def operation(number):
        with lock:
            started.append(number)
            if len(started) == 2:
                both_started.set()
        assert release.wait(3)
        return number

    futures = [pool.submit(operation, number) for number in range(3)]
    def producer():
        futures.append(pool.submit(operation, 3))
        submitted.set()
    producer_thread = threading.Thread(target=producer)
    producer_thread.start()
    try:
        assert both_started.wait(1)
        assert not submitted.wait(.05)
        assert len(started) == 2
    finally:
        release.set()
        producer_thread.join(3)
        pool.executor.shutdown(wait=True)
    assert submitted.is_set()
    assert sorted(future.result() for future in futures) == [0, 1, 2, 3]


def test_failed_provider_returns_capacity_for_the_next_delivery():
    pool = PushDeliveryPool(workers=1, capacity=1)
    try:
        def failed():
            raise ValueError('provider offline')
        with pytest.raises(ValueError):
            pool.submit(failed).result(timeout=1)
        assert pool.submit(lambda: 'delivered').result(timeout=1) == 'delivered'
    finally:
        pool.executor.shutdown(wait=True)
